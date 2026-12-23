export function compareVersions(a, b) {
  const aa = String(a).replace(/^v/i, '').split('.').map(x => Number.parseInt(x, 10) || 0);
  const bb = String(b).replace(/^v/i, '').split('.').map(x => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(aa.length, bb.length); i++) {
    const delta = (aa[i] || 0) - (bb[i] || 0);
    if (delta) return Math.sign(delta);
  }
  return 0;
}

// Retry only a saved APK that the native layer has positively verified.
// An unreadable, corrupt, wrong-package, or wrong-signer file must not block
// downloading a fresh release forever.
export function shouldRetrySavedUpdate(installed, latestVersion) {
  if (installed?.savedUpdateVerified !== true) return false;
  const pendingVersion = String(installed.pendingVersionName || '').trim();
  if (!pendingVersion) return false;
  return compareVersions(pendingVersion, latestVersion) >= 0;
}

const DISMISSED_UPDATE_STORAGE_KEY = 'facehub.dismissed-update.v1';

export function readDismissedUpdateKey(storage) {
  try {
    return storage?.getItem(DISMISSED_UPDATE_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

export function writeDismissedUpdateKey(storage, key) {
  try {
    if (!storage) return;
    if (key) storage.setItem(DISMISSED_UPDATE_STORAGE_KEY, key);
    else storage.removeItem(DISMISSED_UPDATE_STORAGE_KEY);
  } catch {
    // Storage may be unavailable in restricted WebView contexts; updater still works in memory.
  }
}
