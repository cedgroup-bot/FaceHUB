import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { createRemoteJWKSet, jwtVerify } from "https://deno.land/x/jose@v5.9.6/index.ts";
import { createTurnCredential, fetchMeteredIceServers, parseIceUrls } from "./turn-credentials.ts";

// Match the Firebase project validated from FaceHUB_GOOGLE_SERVICES_JSON in CI.
// An explicit Edge Function setting supports a future project rotation without code changes.
function configuredFirebaseProjectId(): string {
  try {
    return Deno.env.get("FACEHUB_FIREBASE_PROJECT_ID") || "facehub-f81c3";
  } catch {
    // Unit tests run without env permission; production Edge Functions can read secrets.
    return "facehub-f81c3";
  }
}
export const FIREBASE_PROJECT_ID = configuredFirebaseProjectId();
const FIREBASE_ISSUER = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
const FIREBASE_JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"),
);
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

/** Accept both client and deployed payload spellings without ambiguity. */
export function readCallId(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const input = body as Record<string, unknown>;
  const camel = input.callId;
  const snake = input.call_id;
  if (camel !== undefined && snake !== undefined && camel !== snake) return null;
  const value = camel ?? snake;
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Uses the exact Firebase project, issuer, audience, algorithm and verified-email
 * requirements enforced by firebase-profile. Never accepts a Supabase access token. */
export async function verifyFaceHubFirebaseToken(token: string) {
  const verified = await jwtVerify(token, FIREBASE_JWKS, {
    algorithms: ["RS256"],
    issuer: FIREBASE_ISSUER,
    audience: FIREBASE_PROJECT_ID,
  });
  const uid = typeof verified.payload.sub === "string" ? verified.payload.sub : "";
  if (!uid || verified.payload.email_verified !== true) {
    throw new Error("A verified Firebase account is required.");
  }
  return { uid, claims: verified.payload };
}

/** Resolve the bearer token using the same Supabase Auth session used by the
 * FaceHUB web client. Keep Firebase verification as a compatibility path for
 * existing trusted Firebase-authenticated clients. */
export async function verifyFaceHUBIdentity(admin: any, token: string) {
  try {
    const { data, error } = await admin.auth.getUser(token);
    if (!error && data?.user?.id) return { uid: data.user.id, provider: "supabase" as const };
  } catch {
    // Firebase tokens are verified independently below; never trust raw claims.
  }
  const firebase = await verifyFaceHubFirebaseToken(token);
  return { uid: firebase.uid, provider: "firebase" as const };
}

/** TURN credentials are issued only to an authenticated FaceHUB identity that
 * belongs to an active call session and both current direct-conversation members. */
export async function authorizeDirectCall(
  admin: any,
  uid: string,
  callId: string,
  provider: "supabase" | "firebase" = "firebase",
) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(callId)) {
    return { ok: false as const, status: 400, error: "A valid call_id is required." };
  }

  const profileQuery = admin.from("profiles").select("id");
  const { data: profile, error: profileError } = await (provider === "supabase"
    ? profileQuery.eq("id", uid).maybeSingle()
    : profileQuery.eq("firebase_uid", uid).maybeSingle());
  if (profileError) throw new Error("Could not resolve the linked FaceHUB identity.");
  if (!profile || typeof profile.id !== "string") {
    return { ok: false as const, status: 403, error: "This account is not linked to a FaceHUB profile." };
  }

  const profileId = profile.id;
  const { data: call, error: callError } = await admin.from("call_sessions")
    .select("id,conversation_id,caller_id,callee_id,status").eq("id", callId).maybeSingle();
  if (callError) throw new Error("Could not verify the call session.");
  if (!call || (call.caller_id !== profileId && call.callee_id !== profileId)) {
    return { ok: false as const, status: 404, error: "An eligible call session was not found." };
  }
  if (call.status !== "ringing" && call.status !== "accepted") {
    return { ok: false as const, status: 409, error: "This call is no longer eligible for TURN credentials." };
  }

  const otherId = call.caller_id === profileId ? call.callee_id : call.caller_id;
  const { data: conversation, error: conversationError } = await admin.from("conversations")
    .select("id,kind").eq("id", call.conversation_id).maybeSingle();
  if (conversationError) throw new Error("Could not verify the direct conversation.");
  if (!conversation || conversation.kind !== "direct") {
    return { ok: false as const, status: 403, error: "The call is no longer attached to a direct conversation." };
  }
  const { data: members, error: membersError } = await admin.from("conversation_members")
    .select("user_id").eq("conversation_id", call.conversation_id);
  if (membersError) throw new Error("Could not verify current conversation membership.");
  const currentMembers = new Set((members ?? []).map((member: { user_id: string }) => member.user_id));
  if (currentMembers.size !== 2 || !currentMembers.has(profileId) || !currentMembers.has(otherId)) {
    return { ok: false as const, status: 403, error: "The call participants are no longer both members of this conversation." };
  }

  return { ok: true as const, profileId, otherId, callId: call.id };
}

export async function handleRequest(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const authorization = request.headers.get("Authorization") || "";
  const bearer = /^Bearer\s+(\S+)$/i.exec(authorization);
  if (!bearer) return jsonResponse({ error: "A valid FaceHUB session is required." }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) return jsonResponse({ error: "TURN service is not configured." }, 503);

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let identity: Awaited<ReturnType<typeof verifyFaceHUBIdentity>>;
  try {
    identity = await verifyFaceHUBIdentity(admin, bearer[1]);
  } catch {
    return jsonResponse({ error: "The FaceHUB session is invalid, expired, or unverified." }, 401);
  }

  let input: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > 8192) return jsonResponse({ error: "Request is too large." }, 413);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!isRecord(parsed)) return jsonResponse({ error: "A JSON object is required." }, 400);
    input = parsed;
  } catch {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400);
  }

  const callId = readCallId(input);
  if (!callId) return jsonResponse({ error: "A valid call ID is required." }, 400);
  try {
    const authorizationResult = await authorizeDirectCall(admin, identity.uid, callId, identity.provider);
    if (!authorizationResult.ok) return jsonResponse({ error: authorizationResult.error }, authorizationResult.status);

    const meteredDomain = Deno.env.get("METERED_DOMAIN") || "";
    const meteredCredentialApiKey = Deno.env.get("METERED_CREDENTIAL_API_KEY") || "";
    if (meteredDomain || meteredCredentialApiKey) {
      if (!meteredDomain || !meteredCredentialApiKey) return jsonResponse({ error: "Metered TURN is only partially configured." }, 503);
      try {
        const iceServers = await fetchMeteredIceServers(meteredDomain, meteredCredentialApiKey);
        return jsonResponse({ provider: "metered", expiresAt: null, iceServers });
      } catch (error) {
        console.error("[messenger-turn-credentials] Metered request failed:", error);
        return jsonResponse({ error: "TURN credentials are temporarily unavailable." }, 502);
      }
    }

    const turnSecret = Deno.env.get("TURN_SHARED_SECRET");
    const turnUrlsRaw = Deno.env.get("TURN_URLS") || "";
    const stunUrlsRaw = Deno.env.get("STUN_URLS") || "stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302";
    if (!turnSecret || !turnUrlsRaw.trim()) return jsonResponse({ error: "TURN relay service is not configured." }, 503);
    if (turnSecret.length < 32) return jsonResponse({ error: "TURN shared secret must contain at least 32 characters." }, 500);

    let turnUrls: string[];
    let stunUrls: string[];
    try {
      turnUrls = parseIceUrls(turnUrlsRaw, "TURN_URLS");
      stunUrls = parseIceUrls(stunUrlsRaw, "STUN_URLS");
    } catch {
      return jsonResponse({ error: "TURN relay URL configuration is invalid." }, 500);
    }

    const expiresAt = Math.floor(Date.now() / 1000) + 10 * 60;
    const credential = await createTurnCredential(authorizationResult.profileId, turnSecret, expiresAt);
    return jsonResponse({
      provider: "coturn",
      expiresAt,
      iceServers: [
        ...stunUrls.map(urls => ({ urls })),
        { urls: turnUrls, username: credential.username, credential: credential.credential },
      ],
    });
  } catch (error) {
    console.error("[messenger-turn-credentials] Authorization failed:", error);
    return jsonResponse({ error: "Could not authorize TURN credentials." }, 500);
  }
}

if (import.meta.main) Deno.serve(handleRequest);
