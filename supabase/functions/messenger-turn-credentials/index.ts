import { createClient } from "https://esm.sh/@supabase/supabase-js@2.120.1";
import { createTurnCredential, parseIceUrls } from "./turn-credentials.ts";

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

export async function handleRequest(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const authorization = request.headers.get("Authorization") || "";
  const bearer = /^Bearer\s+(\S+)$/i.exec(authorization);
  if (!bearer) return jsonResponse({ error: "Authentication required" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const turnSecret = Deno.env.get("TURN_SHARED_SECRET");
  const turnUrlsRaw = Deno.env.get("TURN_URLS") || "";
  const stunUrlsRaw = Deno.env.get("STUN_URLS") || "stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302";

  if (!supabaseUrl || !serviceRoleKey || !turnSecret || !turnUrlsRaw.trim()) {
    return jsonResponse({ error: "TURN relay service is not configured" }, 503);
  }
  if (turnSecret.length < 32) {
    return jsonResponse({ error: "TURN shared secret must contain at least 32 characters" }, 500);
  }

  let turnUrls: string[];
  let stunUrls: string[];
  try {
    turnUrls = parseIceUrls(turnUrlsRaw, "TURN_URLS");
    stunUrls = parseIceUrls(stunUrlsRaw, "STUN_URLS");
  } catch {
    return jsonResponse({ error: "TURN relay URL configuration is invalid" }, 500);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await admin.auth.getUser(bearer[1]);
  if (error || !data.user) return jsonResponse({ error: "Invalid session" }, 401);

  const expiresAt = Math.floor(Date.now() / 1000) + 10 * 60;
  const credential = await createTurnCredential(data.user.id, turnSecret, expiresAt);
  return jsonResponse({
    expiresAt,
    iceServers: [
      ...stunUrls.map(urls => ({ urls })),
      { urls: turnUrls, username: credential.username, credential: credential.credential },
    ],
  });
}

if (import.meta.main) Deno.serve(handleRequest);
