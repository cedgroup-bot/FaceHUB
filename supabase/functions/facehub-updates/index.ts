import { createClient } from "npm:@supabase/supabase-js@2.120.1";

const BUCKET = "facehub-releases";
const MANIFEST_PATH = "stable.json";
const PACKAGE_NAME = "com.facehub.app";
const MAX_MANIFEST_BYTES = 32 * 1024;
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-facehub-release-token",
  "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
};

function response(body: string, status = 200, contentType = "application/json") {
  return new Response(body, {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": contentType,
      "Cache-Control": "no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

function isHexSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function validPayload(payload: Record<string, unknown>, storagePublicBase: string): string | null {
  if (payload.schemaVersion !== 1) return "Unsupported manifest schemaVersion";
  if (payload.packageName !== PACKAGE_NAME) return "Unexpected packageName";
  if (!Number.isSafeInteger(payload.versionCode) || Number(payload.versionCode) < 1) return "Invalid versionCode";
  if (typeof payload.versionName !== "string" || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(payload.versionName)) return "Invalid versionName";
  if (!Number.isSafeInteger(payload.minSupportedVersionCode) || Number(payload.minSupportedVersionCode) < 1 ||
      Number(payload.minSupportedVersionCode) > Number(payload.versionCode)) return "Invalid minSupportedVersionCode";
  if (typeof payload.forceUpdate !== "boolean") return "forceUpdate must be boolean";
  if (!Array.isArray(payload.releaseNotes) || payload.releaseNotes.length > 30 ||
      !payload.releaseNotes.every((item) => typeof item === "string" && item.length <= 240)) return "Invalid releaseNotes";
  if (typeof payload.apkPath !== "string" || !/^releases\/[0-9]+\.[0-9]+\.[0-9]+\/FaceHUB\.apk$/.test(payload.apkPath)) return "Invalid apkPath";
  if (!isHexSha256(payload.apkSha256)) return "Invalid apkSha256";
  if (!isHexSha256(payload.apkSigningCertificateSha256)) return "Invalid apkSigningCertificateSha256";
  if (!Number.isSafeInteger(payload.apkSizeBytes) || Number(payload.apkSizeBytes) < 1 ||
      Number(payload.apkSizeBytes) > 250 * 1024 * 1024) return "Invalid apkSizeBytes";
  if (typeof payload.publishedAt !== "string" || Number.isNaN(Date.parse(payload.publishedAt))) return "Invalid publishedAt";
  const expectedUrl = `${storagePublicBase}/${payload.apkPath.split("/").map(encodeURIComponent).join("/")}`;
  if (payload.apkUrl !== expectedUrl) return "apkUrl does not match the immutable release path";
  return null;
}

async function verifyEnvelope(envelope: unknown, publicKeyB64: string, storagePublicBase: string) {
  if (!envelope || typeof envelope !== "object") return "Manifest must be an object";
  const value = envelope as Record<string, unknown>;
  if (typeof value.keyId !== "string" || !/^[a-zA-Z0-9._-]{1,64}$/.test(value.keyId)) return "Invalid keyId";
  if (typeof value.signature !== "string" || !/^[A-Za-z0-9_-]+$/.test(value.signature)) return "Invalid signature encoding";
  if (!value.payload || typeof value.payload !== "object" || Array.isArray(value.payload)) return "Invalid payload";
  const payload = value.payload as Record<string, unknown>;
  const validationError = validPayload(payload, storagePublicBase);
  if (validationError) return validationError;
  try {
    const rawKey = Uint8Array.from(atob(publicKeyB64), (c) => c.charCodeAt(0));
    const signatureB64 = value.signature.replace(/-/g, "+").replace(/_/g, "/");
    const signature = Uint8Array.from(atob(signatureB64 + "=".repeat((4 - signatureB64.length % 4) % 4)), (c) => c.charCodeAt(0));
    if (rawKey.length !== 32 || signature.length !== 64) return "Invalid Ed25519 key or signature length";
    const key = await crypto.subtle.importKey("raw", rawKey, { name: "Ed25519" }, false, ["verify"]);
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    const valid = await crypto.subtle.verify({ name: "Ed25519" }, key, signature, bytes);
    if (!valid) return "Manifest signature verification failed";
  } catch {
    return "Unable to verify manifest signature";
  }
  return null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (!["GET", "HEAD", "POST"].includes(req.method)) return response(JSON.stringify({ error: "Method not allowed" }), 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const secretKeys = Deno.env.get("SUPABASE_SECRET_KEYS");
  const legacyServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const publicKey = Deno.env.get("FACEHUB_UPDATE_PUBLIC_KEY_B64");
  const adminToken = Deno.env.get("FACEHUB_RELEASE_ADMIN_TOKEN");
  if (!supabaseUrl || (!secretKeys && !legacyServiceKey) || !publicKey) {
    return response(JSON.stringify({ error: "Update service is not configured" }), 503);
  }

  let serviceKey = legacyServiceKey ?? "";
  if (!serviceKey && secretKeys) {
    try {
      serviceKey = JSON.parse(secretKeys).default ?? "";
    } catch {
      return response(JSON.stringify({ error: "Server key configuration error" }), 503);
    }
  }
  if (!serviceKey) return response(JSON.stringify({ error: "Server key unavailable" }), 503);

  const storagePublicBase = `${supabaseUrl}/storage/v1/object/public/${BUCKET}`;
  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  if (req.method === "POST") {
    if (!adminToken || !constantTimeEqual(req.headers.get("x-facehub-release-token") ?? "", adminToken)) {
      return response(JSON.stringify({ error: "Unauthorized" }), 401);
    }
    const contentLength = Number(req.headers.get("content-length") ?? "0");
    if (contentLength > MAX_MANIFEST_BYTES) return response(JSON.stringify({ error: "Manifest too large" }), 413);
    let rawBody: string;
    try {
      rawBody = await req.text();
      if (new TextEncoder().encode(rawBody).length > MAX_MANIFEST_BYTES) return response(JSON.stringify({ error: "Manifest too large" }), 413);
    } catch {
      return response(JSON.stringify({ error: "Unable to read request body" }), 400);
    }
    let envelope: unknown;
    try {
      envelope = JSON.parse(rawBody);
    } catch {
      return response(JSON.stringify({ error: "Invalid JSON" }), 400);
    }
    const validationError = await verifyEnvelope(envelope, publicKey, storagePublicBase);
    if (validationError) return response(JSON.stringify({ error: validationError }), 400);
    const { error } = await admin.storage.from(BUCKET).upload(
      MANIFEST_PATH,
      new TextEncoder().encode(JSON.stringify(envelope)),
      { contentType: "application/json", cacheControl: "0", upsert: true },
    );
    if (error) return response(JSON.stringify({ error: "Manifest publication failed", detail: error.message }), 500);
    return response(JSON.stringify({ published: true, versionCode: (envelope as any).payload.versionCode }));
  }

  const { data, error } = await admin.storage.from(BUCKET).download(MANIFEST_PATH);
  if (error || !data) return response(JSON.stringify({ error: "No stable release has been published yet" }), 404);
  const text = await data.text();
  if (new TextEncoder().encode(text).length > MAX_MANIFEST_BYTES) return response(JSON.stringify({ error: "Stored manifest too large" }), 502);
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch {
    return response(JSON.stringify({ error: "Stored manifest is invalid JSON" }), 502);
  }
  const validationError = await verifyEnvelope(envelope, publicKey, storagePublicBase);
  if (validationError) return response(JSON.stringify({ error: "Stored manifest failed validation", detail: validationError }), 502);
  return req.method === "HEAD" ? new Response(null, { status: 200, headers: corsHeaders }) : response(text);
});
