import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createPublicKey, verify } from "node:crypto";
import { validateReleasePayload, createSignedEnvelope } from "./facehub-update-manifest.mjs";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const privateDer = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
const payload = {
  schemaVersion: 1,
  packageName: "com.facehub.app",
  versionName: "1.0.28",
  versionCode: 28,
  minSupportedVersionCode: 26,
  forceUpdate: false,
  releaseNotes: ["Stability improvements."],
  apkPath: "releases/1.0.28/FaceHUB.apk",
  apkUrl: "https://ijhrjrmqmqlwqnwwfoqp.supabase.co/storage/v1/object/public/facehub-releases/releases/1.0.28/FaceHUB.apk",
  apkSha256: "a".repeat(64),
  apkSigningCertificateSha256: "b".repeat(64),
  apkSizeBytes: 12345678,
  publishedAt: "2026-12-20T00:00:00.000Z"
};

test("accepts a valid FaceHUB release payload", () => {
  assert.deepEqual(validateReleasePayload(payload), []);
});

test("rejects a wrong package id and malformed digest", () => {
  const invalid = { ...payload, packageName: "com.example.app", apkSha256: "bad" };
  assert.ok(validateReleasePayload(invalid).length >= 2);
});

test("rejects downgrade-like compatibility floors", () => {
  const invalid = { ...payload, minSupportedVersionCode: 29 };
  assert.ok(validateReleasePayload(invalid).some((e) => e.includes("minSupportedVersionCode")));
});

test("signs exact compact JSON payload bytes with Ed25519", () => {
  const envelope = createSignedEnvelope(payload, privateDer);
  const signature = Buffer.from(envelope.signature, "base64url");
  assert.equal(verify(null, Buffer.from(JSON.stringify(payload)), publicKey, signature), true);
  assert.equal(envelope.keyId, "facehub-release-2026");
});

test("signature does not validate after payload tampering", () => {
  const envelope = createSignedEnvelope(payload, privateDer);
  const changed = { ...payload, forceUpdate: true };
  assert.equal(verify(null, Buffer.from(JSON.stringify(changed)), publicKey, Buffer.from(envelope.signature, "base64url")), false);
});
