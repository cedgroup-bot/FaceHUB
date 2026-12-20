import { createPrivateKey, sign } from "node:crypto";
import { readFile } from "node:fs/promises";

const PROJECT_REF = "ijhrjrmqmqlwqnwwfoqp";
const BUCKET = "facehub-releases";

export function validateReleasePayload(payload) {
  const errors = [];
  if (payload?.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  if (payload?.packageName !== "com.facehub.app") errors.push("packageName must be com.facehub.app");
  if (!Number.isSafeInteger(payload?.versionCode) || payload.versionCode < 1) errors.push("versionCode must be a positive integer");
  if (typeof payload?.versionName !== "string" || !/^\\d+\\.\\d+\\.\\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(payload.versionName)) errors.push("versionName must be semantic version text");
  if (!Number.isSafeInteger(payload?.minSupportedVersionCode) || payload.minSupportedVersionCode < 1 || payload.minSupportedVersionCode > payload.versionCode) errors.push("minSupportedVersionCode is invalid");
  if (typeof payload?.forceUpdate !== "boolean") errors.push("forceUpdate must be boolean");
  if (!Array.isArray(payload?.releaseNotes) || payload.releaseNotes.length > 30 || !payload.releaseNotes.every((v) => typeof v === "string" && v.length <= 240)) errors.push("releaseNotes is invalid");
  if (typeof payload?.apkPath !== "string" || !/^releases\\/[0-9]+\\.[0-9]+\\.[0-9]+\\/FaceHUB\\.apk$/.test(payload.apkPath)) errors.push("apkPath must be an immutable versioned APK path");
  if (typeof payload?.apkSha256 !== "string" || !/^[a-f0-9]{64}$/.test(payload.apkSha256)) errors.push("apkSha256 must be a lowercase SHA-256 digest");
  if (typeof payload?.apkSigningCertificateSha256 !== "string" || !/^[a-f0-9]{64}$/.test(payload.apkSigningCertificateSha256)) errors.push("apkSigningCertificateSha256 must be a lowercase certificate digest");
  if (!Number.isSafeInteger(payload?.apkSizeBytes) || payload.apkSizeBytes < 1 || payload.apkSizeBytes > 250 * 1024 * 1024) errors.push("apkSizeBytes is outside allowed limits");
  if (typeof payload?.publishedAt !== "string" || Number.isNaN(Date.parse(payload.publishedAt))) errors.push("publishedAt must be an ISO date");
  const expectedUrl = `https://${PROJECT_REF}.supabase.co/storage/v1/object/public/${BUCKET}/${(payload?.apkPath ?? "").split("/").map(encodeURIComponent).join("/")}`;
  if (payload?.apkUrl !== expectedUrl) errors.push("apkUrl does not match the expected public release object");
  return errors;
}

export function createSignedEnvelope(payload, privateKeyPkcs8B64, keyId = "facehub-release-2026") {
  const errors = validateReleasePayload(payload);
  if (errors.length) throw new Error(errors.join("; "));
  const der = Buffer.from(privateKeyPkcs8B64, "base64");
  const key = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  const signature = sign(null, Buffer.from(JSON.stringify(payload), "utf8"), key).toString("base64url");
  return { keyId, payload, signature };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const [payloadPath] = process.argv.slice(2);
  const privateKey = process.env.FACEHUB_RELEASE_PRIVATE_KEY_PKCS8_B64;
  if (!payloadPath || !privateKey) {
    console.error("Usage: FACEHUB_RELEASE_PRIVATE_KEY_PKCS8_B64=<offline-private-key> node scripts/facehub-update-manifest.mjs <payload.json>");
    process.exit(2);
  }
  const payload = JSON.parse(await readFile(payloadPath, "utf8"));
  console.log(JSON.stringify(createSignedEnvelope(payload, privateKey), null, 2));
}
