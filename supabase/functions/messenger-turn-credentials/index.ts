import { createClient } from "https://esm.sh/@supabase/supabase-js@2.120.1";
import { createTurnCredential, fetchMeteredIceServers, parseIceUrls } from "./turn-credentials.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

/** Validate the Supabase access token supplied by supabase.functions.invoke.
 * The request body is never trusted for the caller's identity. */
export async function verifyFaceHubAccessToken(admin: any, token: string) {
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user || data.user.is_anonymous || typeof data.user.id !== "string") {
    throw new Error("A valid signed-in FaceHUB account is required.");
  }
  return { userId: data.user.id };
}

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
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "Authentication service is not configured" }, 503);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  let identity: Awaited<ReturnType<typeof verifyFaceHubAccessToken>>;
  try {
    identity = await verifyFaceHubAccessToken(admin, bearer[1]);
  } catch {
    return jsonResponse({ error: "The FaceHUB session is invalid or expired" }, 401);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "A valid call ID is required" }, 400);
  }
  const requestBody = body && typeof body === "object" && !Array.isArray(body)
    ? body as Record<string, unknown>
    : null;
  // Accept both the current camelCase client contract and the snake_case
  // server/API convention during rollout. If both are supplied they must agree.
  const camelCallId = requestBody?.callId;
  const snakeCallId = requestBody?.call_id;
  if (camelCallId !== undefined && snakeCallId !== undefined && camelCallId !== snakeCallId) {
    return jsonResponse({ error: "Conflicting call IDs were supplied" }, 400);
  }
  const callId = camelCallId ?? snakeCallId ?? null;
  if (typeof callId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(callId)) {
    return jsonResponse({ error: "A valid call ID is required" }, 400);
  }

  // Authentication is not enough: only a participant in a live call may
  // obtain relay credentials. Use the service role only for this scoped lookup.
  const { data: call, error: callLookupError } = await admin
    .from("call_sessions")
    .select("id")
    .eq("id", callId)
    .or(`caller_id.eq.${identity.userId},callee_id.eq.${identity.userId}`)
    .in("status", ["ringing", "accepted"])
    .maybeSingle();
  if (callLookupError) {
    console.error("[messenger-turn-credentials] Call authorization lookup failed:", callLookupError);
    return jsonResponse({ error: "Call authorization is temporarily unavailable" }, 503);
  }
  if (!call) return jsonResponse({ error: "An active call for this account was not found" }, 403);

  // Metered is preferred when its two server-side secrets are configured.
  // Its credential API key is scoped to one pre-created TURN credential.
  const meteredDomain = Deno.env.get("METERED_DOMAIN") || "";
  const meteredCredentialApiKey = Deno.env.get("METERED_CREDENTIAL_API_KEY") || "";
  if (meteredDomain || meteredCredentialApiKey) {
    if (!meteredDomain || !meteredCredentialApiKey) {
      return jsonResponse({ error: "Metered TURN is only partially configured" }, 503);
    }
    try {
      const iceServers = await fetchMeteredIceServers(meteredDomain, meteredCredentialApiKey);
      // Metered's Get Credential endpoint returns ICE servers but no expiry timestamp.
      // Do not invent an expiry; the client must not schedule an unsafe renewal time.
      return jsonResponse({ provider: "metered", expiresAt: null, iceServers });
    } catch (error) {
      console.error("[messenger-turn-credentials] Metered request failed:", error);
      return jsonResponse({ error: "Metered TURN credentials are temporarily unavailable" }, 502);
    }
  }

  // Coturn REST remains available as an alternative provider.
  const turnSecret = Deno.env.get("TURN_SHARED_SECRET");
  const turnUrlsRaw = Deno.env.get("TURN_URLS") || "";
  const stunUrlsRaw = Deno.env.get("STUN_URLS") || "stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302";
  if (!turnSecret || !turnUrlsRaw.trim()) {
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

  const expiresAt = Math.floor(Date.now() / 1000) + 10 * 60;
  const credential = await createTurnCredential(identity.userId, turnSecret, expiresAt);
  return jsonResponse({
    provider: "coturn",
    expiresAt,
    iceServers: [
      ...stunUrls.map(urls => ({ urls })),
      { urls: turnUrls, username: credential.username, credential: credential.credential },
    ],
  });
}

if (import.meta.main) Deno.serve(handleRequest);
