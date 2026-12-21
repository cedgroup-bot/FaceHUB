import { createClient } from "@supabase/supabase-js";
import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createSignedEnvelope } from "./facehub-update-manifest.mjs";

const [apkPath, minimumVersionText, notesText = "Security, stability, and performance improvements."] = process.argv.slice(2);
const supabaseUrl = process.env.FACEHUB_SUPABASE_URL;
const serviceRoleKey = process.env.FACEHUB_SUPABASE_SERVICE_ROLE_KEY;
const adminToken = process.env.FACEHUB_RELEASE_ADMIN_TOKEN;
const privateKey = process.env.FACEHUB_RELEASE_PRIVATE_KEY_PKCS8_B64;
const expectedReleaseCertificate = process.env.FACEHUB_RELEASE_CERT_SHA256;
const projectRef = "ijhrjrmqmqlwqnwwfoqp";
if (supabaseUrl && supabaseUrl.replace(/\/+$/, "") !== "https://" + projectRef + ".supabase.co") {
  fail("FACEHUB_SUPABASE_URL does not match the configured FaceHUB Supabase project.");
}
const bucket = "facehub-releases";
const endpoint = "https://" + projectRef + ".supabase.co/functions/v1/facehub-updates";

function fail(message) {
  console.error(message);
  process.exit(1);
}

const missingArguments = [];
if (!apkPath) missingArguments.push("<signed.apk>");
if (!minimumVersionText) missingArguments.push("<minSupportedVersionCode>");
const missingEnvironment = [
  ["FACEHUB_SUPABASE_URL", supabaseUrl],
  ["FACEHUB_SUPABASE_SERVICE_ROLE_KEY", serviceRoleKey],
  ["FACEHUB_RELEASE_ADMIN_TOKEN", adminToken],
  ["FACEHUB_RELEASE_PRIVATE_KEY_PKCS8_B64", privateKey],
  ["FACEHUB_RELEASE_CERT_SHA256", expectedReleaseCertificate]
].filter(([, value]) => !value).map(([name]) => name);
if (missingArguments.length || missingEnvironment.length) {
  if (missingArguments.length) console.error("Missing arguments: " + missingArguments.join(", "));
  if (missingEnvironment.length) console.error("Missing GitHub Actions secrets/environment variables: " + missingEnvironment.join(", "));
  fail("Release publishing prerequisites are incomplete. No APK or manifest was published.");
}
const minSupportedVersionCode = Number(minimumVersionText);
if (!Number.isSafeInteger(minSupportedVersionCode) || minSupportedVersionCode < 1) fail("minSupportedVersionCode must be a positive integer.");

let badging;
let signerOutput;
try {
  badging = execFileSync("aapt", ["dump", "badging", apkPath], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  signerOutput = execFileSync("apksigner", ["verify", "--verbose", "--print-certs", apkPath], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
} catch (error) {
  fail("Could not inspect APK. Ensure Android SDK build-tools (aapt and apksigner) are on PATH. " + (error.stderr?.toString() ?? error.message));
}
const packageMatch = badging.match(/^package: name='([^']+)' versionCode='([0-9]+)' versionName='([^']+)'/m);
const certificateMatch = signerOutput.match(/Signer #1 certificate SHA-256 digest:\s*([a-fA-F0-9]{64})/);
if (!packageMatch || packageMatch[1] !== "com.facehub.app") fail("APK package ID is not com.facehub.app.");
if (!certificateMatch) fail("Could not read the APK signing certificate SHA-256 digest.");
const pinnedCertificate = expectedReleaseCertificate.replace(/:/g, "").trim().toLowerCase();
if (!/^[a-f0-9]{64}$/.test(pinnedCertificate)) fail("FACEHUB_RELEASE_CERT_SHA256 must be a 64-character SHA-256 fingerprint.");
if (certificateMatch[1].toLowerCase() !== pinnedCertificate) {
  fail("APK signing certificate does not match the pinned production certificate. Refusing to upload or publish this APK.");
}
const versionCode = Number(packageMatch[2]);
const versionName = packageMatch[3];
if (!Number.isSafeInteger(versionCode) || versionCode < 1) fail("APK has an invalid versionCode.");
if (minSupportedVersionCode > versionCode) fail("minSupportedVersionCode cannot exceed this APK versionCode.");

// Refuse to publish an APK whose bundled client does not pin the matching
// Ed25519 public key. This prevents uploading an otherwise valid release that
// every installed client would reject because its verifier key is still blank
// or belongs to a different keypair.
let bundledClient;
try {
  bundledClient = execFileSync("unzip", ["-p", apkPath, "assets/public/assets/facehub-app.js"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"]
  });
} catch (error) {
  fail("Could not inspect the bundled FaceHUB client in the APK. Ensure unzip is installed and the APK contains assets/public/assets/facehub-app.js. " + (error.stderr?.toString() ?? error.message));
}
const privateKeyObject = createPrivateKey({
  key: Buffer.from(privateKey, "base64"),
  format: "der",
  type: "pkcs8"
});
const publicDer = createPublicKey(privateKeyObject).export({ format: "der", type: "spki" });
const expectedPublicKey = publicDer.subarray(publicDer.length - 32).toString("base64");
const pinnedKeyMatch = bundledClient.match(/UPDATE_PUBLIC_KEY_B64\s*=\s*['"]([A-Za-z0-9+/=]+)['"]/);
if (!pinnedKeyMatch || pinnedKeyMatch[1] !== expectedPublicKey) {
  fail("APK does not pin the public key matching FACEHUB_RELEASE_PRIVATE_KEY_PKCS8_B64. Rebuild the APK with the matching UPDATE_PUBLIC_KEY_B64 before publishing. No APK or manifest was uploaded.");
}

const apk = await readFile(apkPath);
const apkSha256 = createHash("sha256").update(apk).digest("hex");
const apkPathInBucket = `releases/${versionName}/FaceHUB.apk`;
const apkUrl = `${supabaseUrl.replace(/\/+$/, "")}/storage/v1/object/public/${bucket}/${apkPathInBucket.split("/").map(encodeURIComponent).join("/")}`;
const client = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });

const { error: uploadError } = await client.storage.from(bucket).upload(apkPathInBucket, apk, {
  contentType: "application/vnd.android.package-archive",
  cacheControl: "31536000",
  upsert: false
});
if (uploadError) {
  // Permit safe retries only when the immutable object already contains these exact APK bytes.
  const existing = await fetch(apkUrl, { cache: "no-store" });
  if (!existing.ok) fail("APK upload failed: " + uploadError.message);
  const existingHash = createHash("sha256").update(new Uint8Array(await existing.arrayBuffer())).digest("hex");
  if (existingHash !== apkSha256) fail("Release path already exists with different bytes; refusing to overwrite an immutable release.");
}

const payload = {
  schemaVersion: 1,
  packageName: "com.facehub.app",
  versionName,
  versionCode,
  minSupportedVersionCode,
  forceUpdate: process.env.FACEHUB_FORCE_UPDATE === "true",
  releaseNotes: notesText.split("|").map(note => note.trim()).filter(Boolean).slice(0, 30),
  apkPath: apkPathInBucket,
  apkUrl,
  apkSha256,
  apkSigningCertificateSha256: certificateMatch[1].toLowerCase(),
  apkSizeBytes: apk.length,
  publishedAt: new Date().toISOString()
};
const envelope = createSignedEnvelope(payload, privateKey);
const publishResponse = await fetch(endpoint, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-facehub-release-token": adminToken
  },
  body: JSON.stringify(envelope)
});
if (!publishResponse.ok) {
  const detail = await publishResponse.text();
  fail("APK was uploaded but manifest publication failed (HTTP " + publishResponse.status + "): " + detail);
}
console.log(JSON.stringify({
  published: true,
  packageName: payload.packageName,
  versionName,
  versionCode,
  apkSizeBytes: payload.apkSizeBytes,
  apkSha256,
  apkSigningCertificateSha256: payload.apkSigningCertificateSha256,
  apkUrl
}, null, 2));
