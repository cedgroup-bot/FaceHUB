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
    if (!url || !serviceKey) return json({ error: "Push service is not configured" }, 503);
    const service = createClient(url, serviceKey, { auth: { persistSession: false } });
    const expectedSecret = Deno.env.get("FACEHUB_PUSH_WEBHOOK_SECRET") || "";
    const providedSecret = req.headers.get("x-facehub-hook-secret") || "";
    const expectedBytes = new TextEncoder().encode(expectedSecret);
    const providedBytes = new TextEncoder().encode(providedSecret);
    let mismatch = expectedBytes.length ^ providedBytes.length;
    const compareLength = Math.max(expectedBytes.length, providedBytes.length);
    for (let i = 0; i < compareLength; i++) mismatch |= (expectedBytes[i] || 0) ^ (providedBytes[i] || 0);
    if (!expectedSecret || mismatch !== 0) return json({ error: "Unauthorized webhook" }, 401);

    const payload = await req.json().catch(() => null);
    const version = typeof payload?.version === "string" ? payload.version : "";
    const releaseUrl = typeof payload?.release_url === "string" ? payload.release_url : "";
    if (!/^\d+\.\d+\.\d+$/.test(version) || !/^https:\/\/github\.com\/cedgroup-bot\/FaceHUB\/releases\/tag\/v\d+\.\d+\.\d+$/.test(releaseUrl)) {
      return json({ error: "A valid FaceHUB version and official release URL are required" }, 400);
    }

    const { data: devices, error } = await service.from("push_devices").select("token").eq("platform", "android");
    if (error) return json({ error: "Could not load registered Android devices" }, 500);
    if (!devices?.length) return json({ sent: 0, failed: 0, reason: "No registered Android devices" });

    const rawAccount = Deno.env.get("FCM_SERVICE_ACCOUNT_JSON");
    if (!rawAccount) return json({ error: "FCM service account is not configured" }, 503);
    const account = JSON.parse(rawAccount);
    if (!account.project_id || !account.client_email || !account.private_key) return json({ error: "FCM service account is incomplete" }, 503);
    const key = await importPKCS8(account.private_key, "RS256");
    const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/firebase.messaging" })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" }).setIssuer(account.client_email)
      .setAudience("https://oauth2.googleapis.com/token").setIssuedAt().setExpirationTime("1h").sign(key);
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion })
    });
    if (!tokenResponse.ok) return json({ error: "Could not authenticate with Firebase Cloud Messaging" }, 502);
    const { access_token: accessToken } = await tokenResponse.json();
    if (typeof accessToken !== "string" || !accessToken) return json({ error: "FCM access token was missing" }, 502);

    const results = await Promise.all(devices.map(async device => {
      try {
        const response = await fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
          method: "POST",
          headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ message: {
            token: device.token,
            notification: { title: "FaceHUB update available", body: `FaceHUB ${version} is ready. Tap to view and install the update.` },
            data: { kind: "app_update", version, release_url: releaseUrl },
            android: { priority: "high", notification: { channel_id: "facehub_notifications", click_action: "com.facehub.app.OPEN_APP_UPDATE" } }
          } })
        });
        const responseBody = await response.json().catch(() => ({}));
        const unregistered = (responseBody?.error?.details || []).some((item: any) => item?.errorCode === "UNREGISTERED");
        return { ok: response.ok, token: device.token, unregistered };
      } catch {
        return { ok: false, token: device.token, unregistered: false };
      }
    }));
    const invalid = results.filter(item => item.unregistered).map(item => item.token);
    if (invalid.length) await service.from("push_devices").delete().in("token", invalid);
    const failed = results.filter(item => !item.ok).length;
    return json({ sent: results.length - failed, failed });
  } catch (error) {
    console.error("[send-app-update-notification] Delivery failed", error instanceof Error ? error.name : "unknown");
    return json({ error: "Update notification delivery failed" }, 500);
  }
});
