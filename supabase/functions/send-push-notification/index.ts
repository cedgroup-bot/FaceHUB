import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SignJWT, importPKCS8 } from "npm:jose@5.9.6";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-facehub-hook-secret" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !serviceKey) {
      console.error("[send-push-notification] Supabase service configuration missing");
      return json({ error: "Push service is not configured" }, 503);
    }

    const service = createClient(url, serviceKey, { auth: { persistSession: false } });
    const hookSecret = req.headers.get("x-facehub-hook-secret") || "";
    const { data: verified, error: verifyError } = await service.rpc("verify_push_webhook_secret", { p_secret: hookSecret });
    if (verifyError || verified !== true) {
      console.error("[send-push-notification] Webhook verification failed", verifyError?.code || "secret_mismatch");
      return json({ error: "Unauthorized webhook" }, 401);
    }

    let payload: { notification_id?: unknown };
    try {
      payload = await req.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    const notificationId = payload?.notification_id;
    if (typeof notificationId !== "string" || notificationId.length < 1 || notificationId.length > 128) {
      return json({ error: "notification_id is required" }, 400);
    }

    const { data: notification, error: notificationError } = await service.from("notifications")
      .select("id,recipient_id,actor_id,kind,body,entity_type,entity_id")
      .eq("id", notificationId).maybeSingle();
    if (notificationError || !notification) {
      console.error("[send-push-notification] Notification lookup failed", notificationError?.code || "not_found");
      return json({ error: "Notification not found" }, 404);
    }

    const [{ data: devices, error: devicesError }, { data: actor, error: actorError }] = await Promise.all([
      service.from("push_devices").select("token,platform").eq("user_id", notification.recipient_id).eq("platform", "android"),
      service.from("profiles").select("display_name").eq("id", notification.actor_id).maybeSingle()
    ]);
    if (devicesError) {
      console.error("[send-push-notification] Recipient device lookup failed", devicesError.code);
      return json({ error: "Could not load recipient devices" }, 500);
    }
    if (!devices?.length) return json({ sent: 0, failed: 0, reason: "No registered recipient devices" });
    if (actorError) console.warn("[send-push-notification] Actor profile lookup failed", actorError.code);

    const serviceAccountText = Deno.env.get("FCM_SERVICE_ACCOUNT_JSON");
    if (!serviceAccountText) {
      console.error("[send-push-notification] FCM service-account secret is missing");
      return json({ error: "FCM service account is not configured" }, 503);
    }

    let account: { project_id?: string; client_email?: string; private_key?: string };
    try {
      account = JSON.parse(serviceAccountText);
    } catch {
      console.error("[send-push-notification] FCM service-account secret is not valid JSON");
      return json({ error: "FCM service-account configuration is invalid" }, 503);
    }
    if (!account.project_id || !account.client_email || !account.private_key) {
      console.error("[send-push-notification] FCM service-account fields are incomplete", { project_id_present: Boolean(account.project_id), client_email_present: Boolean(account.client_email), private_key_present: Boolean(account.private_key) });
      return json({ error: "FCM service-account configuration is incomplete" }, 503);
    }

    let key;
    try {
      key = await importPKCS8(account.private_key, "RS256");
    } catch (error) {
      console.error("[send-push-notification] FCM private key could not be imported", error instanceof Error ? error.name : "unknown");
      return json({ error: "FCM service-account private key is invalid" }, 503);
    }

    let accessToken: string;
    try {
      const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/firebase.messaging" })
        .setProtectedHeader({ alg: "RS256", typ: "JWT" })
        .setIssuer(account.client_email)
        .setAudience("https://oauth2.googleapis.com/token")
        .setIssuedAt()
        .setExpirationTime("1h")
        .sign(key);

      const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
        signal: AbortSignal.timeout(15000)
      });
      if (!tokenResponse.ok) {
        console.error("[send-push-notification] Google OAuth token endpoint rejected credentials", tokenResponse.status);
        return json({ error: "Could not obtain FCM access token" }, 502);
      }
      const tokenPayload = await tokenResponse.json();
      if (typeof tokenPayload?.access_token !== "string" || !tokenPayload.access_token) {
        console.error("[send-push-notification] Google OAuth response did not contain an access token");
        return json({ error: "FCM access token response was invalid" }, 502);
      }
      accessToken = tokenPayload.access_token;
    } catch (error) {
      console.error("[send-push-notification] FCM OAuth request failed", error instanceof Error ? error.name : "unknown");
      return json({ error: "FCM authentication is temporarily unavailable" }, 502);
    }

    const title = actor?.display_name || "FaceHUB";
    const body = notification.body || (notification.kind === "call" ? "Incoming call" : "You have a new notification");
    const messengerMessage = notification.kind === "message" && notification.entity_type === "conversation";

    const results = await Promise.all((devices || []).map(async device => {
      const message = {
        token: device.token,
        data: {
          notification_id: notification.id,
          kind: notification.kind,
          entity_type: notification.entity_type || "",
          entity_id: notification.entity_id || "",
          title,
          body
        },
        android: {
          priority: "high",
          ...(messengerMessage ? {} : {
            notification: {
              channel_id: notification.kind === "call" ? "facehub_calls" : "facehub_notifications",
              ...(notification.kind === "call" ? { sound: "default" } : {})
            }
          })
        },
        // Messenger is data-only so the native Android service receives it in
        // the background and can create a conversation bubble. Other types
        // retain system-rendered notification payloads.
        ...(messengerMessage ? {} : { notification: { title, body } })
      };

      try {
        const response = await fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
          method: "POST",
          headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ message }),
          signal: AbortSignal.timeout(15000)
        });
        const responseBody = await response.json().catch(() => ({}));
        const errorDetails = responseBody?.error?.details || [];
        const unregistered = errorDetails.some((detail: any) => detail?.errorCode === "UNREGISTERED");
        const errorCode = responseBody?.error?.status || (response.ok ? undefined : `HTTP_${response.status}`);
        return { ok: response.ok, token: device.token, unregistered, errorCode };
      } catch (error) {
        console.error("[send-push-notification] FCM send request failed", error instanceof Error ? error.name : "unknown");
        return { ok: false, token: device.token, unregistered: false, errorCode: "NETWORK_ERROR" };
      }
    }));

    const invalidTokens = results.filter(result => result.unregistered).map(result => result.token);
    if (invalidTokens.length) {
      const { error: cleanupError } = await service.from("push_devices")
        .delete()
        .eq("user_id", notification.recipient_id)
        .in("token", invalidTokens);
      if (cleanupError) console.error("[send-push-notification] Invalid token cleanup failed", cleanupError.code);
    }

    const failed = results.filter(result => !result.ok);
    if (failed.length) {
      console.warn("[send-push-notification] Some FCM sends failed", failed.map(result => result.errorCode));
    }
    return json({ sent: results.length - failed.length, failed: failed.length });
  } catch (error) {
    // Keep the endpoint observable without leaking service credentials, tokens,
    // notification contents, or provider response bodies.
    console.error("[send-push-notification] Unhandled delivery failure", error instanceof Error ? error.name : "unknown");
    return json({ error: "Push delivery failed unexpectedly" }, 500);
  }
});
