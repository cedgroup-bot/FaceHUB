import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SignJWT, importPKCS8 } from "npm:jose@5.9.6";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-facehub-hook-secret" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const url = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const service = createClient(url, serviceKey, { auth: { persistSession: false } });
  const hookSecret = req.headers.get("x-facehub-hook-secret") || "";
  const { data: verified, error: verifyError } = await service.rpc("verify_push_webhook_secret", { p_secret: hookSecret });
  if (verifyError || verified !== true) return json({ error: "Unauthorized webhook" }, 401);
  let payload: { notification_id?: unknown };
  try {
    payload = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }
  const notification_id = payload?.notification_id;
  if (typeof notification_id !== "string" || notification_id.length < 1 || notification_id.length > 128) {
    return json({ error: "notification_id is required" }, 400);
  }

  const { data: notification, error: notificationError } = await service.from("notifications")
    .select("id,recipient_id,actor_id,kind,body,entity_type,entity_id")
    .eq("id", notification_id).maybeSingle();
  if (notificationError || !notification) return json({ error: "Notification not found" }, 404);
  const [{ data: devices, error: devicesError }, { data: actor }] = await Promise.all([
    service.from("push_devices").select("token,platform").eq("user_id", notification.recipient_id).eq("platform", "android"),
    service.from("profiles").select("display_name").eq("id", notification.actor_id).maybeSingle()
  ]);
  if (devicesError) return json({ error: "Could not load recipient devices" }, 500);
  if (!devices?.length) return json({ sent: 0, reason: "No registered recipient devices" });

  const serviceAccountText = Deno.env.get("FCM_SERVICE_ACCOUNT_JSON");
  if (!serviceAccountText) return json({ error: "FCM_SERVICE_ACCOUNT_JSON is not configured" }, 503);
  let account: { project_id?: string; client_email?: string; private_key?: string };
  try {
    account = JSON.parse(serviceAccountText);
  } catch {
    return json({ error: "FCM service-account configuration is invalid JSON" }, 503);
  }
  if (!account.project_id || !account.client_email || !account.private_key) {
    return json({ error: "FCM service-account configuration is incomplete" }, 503);
  }
  let key;
  try {
    key = await importPKCS8(account.private_key, "RS256");
  } catch {
    return json({ error: "FCM service-account private key is invalid" }, 503);
  }
  const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/firebase.messaging" })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(account.client_email)
    .setAudience("https://oauth2.googleapis.com/token")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(key);
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion })
  });
  if (!tokenResponse.ok) {
    // Do not return Google's response body: it may contain operational details.
    return json({ error: "Could not obtain FCM access token" }, 502);
  }
  const { access_token } = await tokenResponse.json();
  const title = actor?.display_name || "FaceHUB";
  const body = notification.body || (notification.kind === "call" ? "Incoming call" : "You have a new notification");
  const results = await Promise.all((devices || []).map(async device => {
    const response = await fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${access_token}`, "Content-Type": "application/json" },
      const messengerMessage = notification.kind === "message" && notification.entity_type === "conversation";
      const fcmMessage = {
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
        // Messenger uses data-only delivery so the native Firebase service can
        // create a true Android conversation bubble while the WebView is closed.
        // Other notification types retain the system-rendered notification.
        ...(messengerMessage ? {} : { notification: { title, body } })
      };
      body: JSON.stringify({ message: fcmMessage })    });
    const responseBody = await response.json().catch(() => ({}));
    const unregistered = (responseBody?.error?.details || []).some((detail: any) => detail?.errorCode === "UNREGISTERED");
    return { ok: response.ok, status: response.status, token: device.token, unregistered };
  }));
  const invalidTokens = results.filter(r => r.unregistered).map(r => r.token);
  // A token can be reassigned while FCM requests are in flight. Scope cleanup
  // to the recipient owner so a stale send cannot delete another account's row.
  if (invalidTokens.length) {
    await service.from("push_devices")
      .delete()
      .eq("user_id", notification.recipient_id)
      .in("token", invalidTokens);
  }
  return json({ sent: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length });
});
