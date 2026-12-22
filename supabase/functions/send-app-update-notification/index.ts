import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SignJWT, importPKCS8, createRemoteJWKSet, jwtVerify } from "npm:jose@5.9.6";

const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
const GITHUB_OIDC_AUDIENCE = "facehub-release-notify";
const GITHUB_OIDC_KEYS = createRemoteJWKSet(new URL("https://token.actions.githubusercontent.com/.well-known/jwks"));

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-facehub-hook-secret" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const PAGE_SIZE = 500;
const SEND_CONCURRENCY = 25;
const REQUEST_TIMEOUT_MS = 15_000;

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !serviceKey) return json({ error: "Push service is not configured" }, 503);
    const service = createClient(url, serviceKey, { auth: { persistSession: false } });
    const authorization = req.headers.get("authorization") || "";
    const oidcToken = authorization.match(/^Bearer\s+(.+)$/i)?.[1] || "";
    if (!oidcToken) return json({ error: "Missing GitHub Actions OIDC token" }, 401);

    let claims: Record<string, unknown>;
    try {
      const verified = await jwtVerify(oidcToken, GITHUB_OIDC_KEYS, {
        issuer: GITHUB_OIDC_ISSUER,
        audience: GITHUB_OIDC_AUDIENCE
      });
      claims = verified.payload as Record<string, unknown>;
    } catch {
      return json({ error: "Invalid GitHub Actions OIDC token" }, 401);
    }

    // Restrict privileged push fan-out to explicitly allowlisted manual workflows on main.
    const allowedWorkflows = new Set([
      "cedgroup-bot/FaceHUB/.github/workflows/android-debug.yml@refs/heads/main",
      "cedgroup-bot/FaceHUB/.github/workflows/notify-existing-release.yml@refs/heads/main"
    ]);
    if (
      claims.repository !== "cedgroup-bot/FaceHUB" ||
      claims.ref !== "refs/heads/main" ||
      typeof claims.workflow_ref !== "string" ||
      !allowedWorkflows.has(claims.workflow_ref) ||
      claims.event_name !== "workflow_dispatch"
    ) {
      return json({ error: "GitHub Actions identity is not authorized to publish app updates" }, 403);
    }

    const payload = await req.json().catch(() => null);
    const version = typeof payload?.version === "string" ? payload.version : "";
    const releaseUrl = typeof payload?.release_url === "string" ? payload.release_url : "";
    if (!/^\d+\.\d+\.\d+$/.test(version) || !/^https:\/\/github\.com\/cedgroup-bot\/FaceHUB\/releases\/tag\/v\d+\.\d+\.\d+$/.test(releaseUrl)) {
      return json({ error: "A valid FaceHUB version and official release URL are required" }, 400);
    }

    // Supabase applies a default row limit; page explicitly so every registered device is considered.
    const deviceTokens: string[] = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { data, error } = await service.from("push_devices").select("token")
        .eq("platform", "android").range(offset, offset + PAGE_SIZE - 1);
      if (error) return json({ error: "Could not load registered Android devices" }, 500);
      for (const device of data || []) {
        if (typeof device.token === "string" && device.token.length > 0) deviceTokens.push(device.token);
      }
      if (!data || data.length < PAGE_SIZE) break;
    }
    const tokens = [...new Set(deviceTokens)];
    if (!tokens.length) return json({ sent: 0, failed: 0, reason: "No registered Android devices" });

    const rawAccount = Deno.env.get("FCM_SERVICE_ACCOUNT_JSON");
    if (!rawAccount) return json({ error: "FCM service account is not configured" }, 503);
    let account: { project_id?: string; client_email?: string; private_key?: string };
    try {
      account = JSON.parse(rawAccount);
    } catch {
      return json({ error: "FCM service account JSON is invalid" }, 503);
    }
    if (!account.project_id || !account.client_email || !account.private_key) return json({ error: "FCM service account is incomplete" }, 503);

    let key;
    try {
      key = await importPKCS8(account.private_key, "RS256");
    } catch {
      return json({ error: "FCM service account private key is invalid" }, 503);
    }
    const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/firebase.messaging" })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" }).setIssuer(account.client_email)
      .setAudience("https://oauth2.googleapis.com/token").setIssuedAt().setExpirationTime("1h").sign(key);
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (!tokenResponse.ok) return json({ error: "Could not authenticate with Firebase Cloud Messaging" }, 502);
    const { access_token: accessToken } = await tokenResponse.json();
    if (typeof accessToken !== "string" || !accessToken) return json({ error: "FCM access token was missing" }, 502);

    let sent = 0;
    let failed = 0;
    const invalid: string[] = [];
    for (let offset = 0; offset < tokens.length; offset += SEND_CONCURRENCY) {
      const batch = tokens.slice(offset, offset + SEND_CONCURRENCY);
      const results = await Promise.all(batch.map(async deviceToken => {
        try {
          const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id!)}/messages:send`, {
            method: "POST",
            headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
            body: JSON.stringify({ message: {
              token: deviceToken,
              notification: { title: "FaceHUB update available", body: `FaceHUB ${version} is ready. Tap to view and install the update.` },
              data: { kind: "app_update", version, release_url: releaseUrl },
              android: { priority: "high", notification: { channel_id: "facehub_notifications", click_action: "com.facehub.app.OPEN_APP_UPDATE" } }
            } }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
          });
          const responseBody = await response.json().catch(() => ({}));
          const unregistered = (responseBody?.error?.details || []).some((item: any) => item?.errorCode === "UNREGISTERED");
          return { ok: response.ok, token: deviceToken, unregistered };
        } catch {
          return { ok: false, token: deviceToken, unregistered: false };
        }
      }));
      sent += results.filter(item => item.ok).length;
      failed += results.filter(item => !item.ok).length;
      invalid.push(...results.filter(item => item.unregistered).map(item => item.token));
    }

    // Keep cleanup requests bounded as well; a failed cleanup must not hide delivery totals.
    for (let offset = 0; offset < invalid.length; offset += 100) {
      const batch = invalid.slice(offset, offset + 100);
      const { error: cleanupError } = await service.from("push_devices").delete().in("token", batch);
      if (cleanupError) console.error("[send-app-update-notification] Invalid-token cleanup failed");
    }
    return json({ sent, failed, invalid_tokens_removed: invalid.length });
  } catch (error) {
    console.error("[send-app-update-notification] Delivery failed", error instanceof Error ? error.name : "unknown");
    return json({ error: "Update notification delivery failed" }, 500);
  }
});
