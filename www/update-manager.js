import { verifyAsync } from '@noble/ed25519';
import { FaceHUBUpdater } from '@facehub/capacitor-updater';

const UPDATE_ENDPOINT = 'https://ijhrjrmqmqlwqnwwfoqp.supabase.co/functions/v1/facehub-updates';
const publishableKey = window.FACEHUB_CONFIG?.supabasePublishableKey;
// Public Ed25519 key is intentionally unset until the owner generates and pins
// the production update key. Empty means fail closed; never skip verification.
const UPDATE_PUBLIC_KEY_B64 = 'LOh1zLVaqZ0zCFRfSFdE4IUh0K7uYgS9bQdEnfwdYqU=';

function decodeBase64Url(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}

function decodeBase64(value) {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0));
}

function validPayload(payload) {
  return payload && payload.schemaVersion === 1 &&
    payload.packageName === 'com.facehub.app' &&
    Number.isSafeInteger(payload.versionCode) && payload.versionCode > 0 &&
    typeof payload.versionName === 'string' &&
    Number.isSafeInteger(payload.minSupportedVersionCode) &&
    payload.minSupportedVersionCode > 0 &&
    payload.minSupportedVersionCode <= payload.versionCode &&
    typeof payload.forceUpdate === 'boolean' &&
    Array.isArray(payload.releaseNotes) &&
    typeof payload.apkUrl === 'string' && payload.apkUrl.startsWith('https://') &&
    typeof payload.apkPath === 'string' &&
    /^[a-f0-9]{64}$/.test(payload.apkSha256) &&
    /^[a-f0-9]{64}$/.test(payload.apkSigningCertificateSha256) &&
    Number.isSafeInteger(payload.apkSizeBytes) && payload.apkSizeBytes > 0 &&
    typeof payload.publishedAt === 'string';
}

async function verifyEnvelope(envelope) {
  if (!UPDATE_PUBLIC_KEY_B64) throw new Error('The trusted update-signing public key has not been configured.');
  if (!envelope || typeof envelope.keyId !== 'string' ||
      !envelope.payload || !validPayload(envelope.payload) ||
      typeof envelope.signature !== 'string') {
    throw new Error('The update manifest has an invalid structure.');
  }
  const publicKey = decodeBase64(UPDATE_PUBLIC_KEY_B64);
  if (publicKey.length !== 32) throw new Error('The pinned update public key is invalid.');
  const signature = decodeBase64Url(envelope.signature);
  const message = new TextEncoder().encode(JSON.stringify(envelope.payload));
  if (!await verifyAsync(signature, message, publicKey)) {
    throw new Error('The update manifest signature is invalid.');
  }
  return envelope.payload;
}

export async function checkForUpdates() {
  const native = await FaceHUBUpdater.getInstalledInfo().catch(() => null);
  if (!native) return { supported: false, updateAvailable: false };
  if (native.packageName !== 'com.facehub.app' || !native.signingCertificateSha256) {
    throw new Error('Installed FaceHUB identity could not be verified.');
  }
  const response = await fetch(UPDATE_ENDPOINT, {
    method: 'GET',
    cache: 'no-store',
    headers: { Accept: 'application/json', ...(publishableKey ? { apikey: publishableKey } : {}) }
  });
  if (!response.ok) {
    if (response.status === 503) {
      throw new Error('FaceHUB updates are being prepared. Please try again later.');
    }
    if (response.status === 404) {
      throw new Error('No FaceHUB update has been published yet. You can keep using this version.');
    }
    if (response.status === 502) {
      throw new Error('The update information could not be verified. Installation was blocked for your safety.');
    }
    if (response.status >= 500) {
      throw new Error('The update service is temporarily unavailable. Please try again later.');
    }
    throw new Error(`Unable to check for updates (HTTP ${response.status}).`);
  }
  let envelope;
  try {
    envelope = await response.json();
  } catch {
    throw new Error('The update service returned an invalid response. No update was installed.');
  }
  const release = await verifyEnvelope(envelope);
  if (release.apkSigningCertificateSha256.toLowerCase() !== native.signingCertificateSha256.toLowerCase()) {
    throw new Error('This release is signed with a different production certificate. Update blocked.');
  }
  if (release.packageName !== native.packageName) throw new Error('Update package identity mismatch.');
  const updateAvailable = release.versionCode > native.versionCode;
  const result = { supported: true, updateAvailable, currentVersionCode: native.versionCode, currentVersionName: native.versionName, release };
  if (updateAvailable) window.dispatchEvent(new CustomEvent('facehub:update-available', { detail: result }));
  return result;
}

export async function downloadAndInstallUpdate(release) {
  if (!release || !validPayload(release)) throw new Error('Invalid update release data.');
  const native = await FaceHUBUpdater.getInstalledInfo();
  if (release.apkSigningCertificateSha256.toLowerCase() !== native.signingCertificateSha256.toLowerCase()) {
    throw new Error('Production signing certificate mismatch. Installation blocked.');
  }
  const progressHandle = await FaceHUBUpdater.addListener('downloadProgress', progress => {
    window.dispatchEvent(new CustomEvent('facehub:update-progress', { detail: progress }));
  });
  try {
    await FaceHUBUpdater.downloadVerifiedApk({
      url: release.apkUrl,
      sha256: release.apkSha256,
      certificateSha256: release.apkSigningCertificateSha256,
      sizeBytes: release.apkSizeBytes,
      versionCode: release.versionCode
    });
  } finally {
    await progressHandle.remove();
  }
  const permission = await FaceHUBUpdater.canInstallPackages();
  if (!permission.allowed) {
    await FaceHUBUpdater.openInstallPermissionSettings();
    return { permissionRequired: true, cachedForRetry: true };
  }
  await FaceHUBUpdater.installVerifiedApk({
    versionCode: release.versionCode,
    sha256: release.apkSha256,
    certificateSha256: release.apkSigningCertificateSha256
  });
  return { installerOpened: true };
}
