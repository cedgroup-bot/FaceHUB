import { createClient } from "https://esm.sh/@supabase/supabase-js@2.120.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function createTurnCredential(userId: string, secret: string, expiresAt: number) {
  const username = `${expiresAt}:${userId}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(username));
  return { username, credential: encodeBase64(new Uint8Array(signature)) };
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const authorization = request.headers.get("Authorization") || "";
  const token = authorization.replace(/^Bearer\s+/i, "");
  if (!token || token === authorization) return jsonResponse({ error: "Authentication required" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const turnSecret = Deno.env.get("TURN_SHARED_SECRET");
  const turnUrls = (Deno.env.get("TURN_URLS") || "").split(",").map(value => value.trim()).filter(Boolean);
  const stunUrls = (Deno.env.get("STUN_URLS") || "stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302")
    .split(",").map(value => value.trim()).filter(Boolean);

  if (!supabaseUrl || !serviceRoleKey || !turnSecret || !turnUrls.length) {
    return jsonResponse({ error: "TURN relay service is not configured" }, 503);
  }
  if (turnSecret.length < 32) return jsonResponse({ error: "TURN shared secret must contain at least 32 characters" }, 500);

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return jsonResponse({ error: "Invalid session" }, 401);

  // Coturn REST API credentials expire after ten minutes and are scoped to this authenticated user.
  const expiresAt = Math.floor(Date.now() / 1000) + 10 * 60;
  const credential = await createTurnCredential(data.user.id, turnSecret, expiresAt);
  return jsonResponse({
    expiresAt,
    iceServers: [
      ...stunUrls.map(urls => ({ urls })),
      { urls: turnUrls, username: credential.username, credential: credential.credential },
    ],
  });
});
