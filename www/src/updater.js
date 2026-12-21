import { registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';

const NativeUpdater = registerPlugin('FaceHUBUpdater');
const OWNER = 'cedgroup-bot';
const REPO = 'FaceHUB';
const CURRENT_VERSION = '1.1.0';
let inFlightCheck = null;
let lastOfferedTag = null;

function compareVersions(a, b) {
  const aa = String(a).replace(/^v/i, '').split('.').map(x => Number.parseInt(x, 10) || 0);
  const bb = String(b).replace(/^v/i, '').split('.').map(x => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(aa.length, bb.length); i++) {
    const delta = (aa[i] || 0) - (bb[i] || 0);
    if (delta) return Math.sign(delta);
  }
  return 0;
}

async function latestRelease() {
  const response = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json' },
    cache: 'no-store'
  });
  if (!response.ok) throw new Error(`Update service returned HTTP ${response.status}.`);
  const release = await response.json();
  if (release.draft || release.prerelease) throw new Error('The latest GitHub release is not a stable public release.');
  const tag = String(release.tag_name || '');
  const version = tag.replace(/^v/i, '');
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('The release tag has an invalid FaceHUB version.');
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const apk = assets.find(x => x.name === `FaceHUB-v${version}-release.apk`);
  const checksum = assets.find(x => x.name === `FaceHUB-v${version}-release.apk.sha256`);
  if (!apk?.browser_download_url || !checksum?.browser_download_url) {
    throw new Error('The release is missing its APK or SHA-256 checksum asset.');
  }
  const checksumResponse = await fetch(checksum.browser_download_url, { cache: 'no-store' });
  if (!checksumResponse.ok) throw new Error('Could not retrieve the release SHA-256 checksum.');
  const checksumText = (await checksumResponse.text()).trim();
  const match = checksumText.match(/^([a-f0-9]{64})\s+\*?FaceHUB-v[\d.]+-release\.apk$/i);
  if (!match) throw new Error('The release checksum file has an invalid format.');
  return { tag, version, apkUrl: apk.browser_download_url, sha256: match[1].toLowerCase(), releaseUrl: release.html_url };
}

export async function checkForUpdates({ force = false } = {}) {
  if (inFlightCheck) return inFlightCheck;
  inFlightCheck = (async () => {
    const release = await latestRelease();
    const available = compareVersions(release.version, CURRENT_VERSION) > 0;
    const result = { available, currentVersion: CURRENT_VERSION, latestVersion: release.version,
      releaseUrl: release.releaseUrl, tag: release.tag };
    if (available) {
      lastOfferedTag = release.tag;
      window.dispatchEvent(new CustomEvent('facehub:update-available', { detail: result }));
    } else if (force) {
      window.dispatchEvent(new CustomEvent('facehub:update-current', { detail: result }));
    }
    return result;
  })().finally(() => { inFlightCheck = null; });
  return inFlightCheck;
}

export async function downloadUpdate() {
  const release = await latestRelease();
  if (compareVersions(release.version, CURRENT_VERSION) <= 0) {
    throw new Error('No newer stable FaceHUB release is available.');
  }
  const result = await NativeUpdater.downloadAndVerify({ url: release.apkUrl, sha256: release.sha256 });
  window.dispatchEvent(new CustomEvent('facehub:update-downloaded', {
    detail: { version: release.version, ...result }
  }));
  return { version: release.version, ...result };
}

export async function installDownloadedUpdate() {
  const status = await NativeUpdater.status();
  if (!status.downloaded) throw new Error('No verified update is saved. Download the update first.');
  const result = await NativeUpdater.install();
  if (result?.permissionRequired) {
    window.dispatchEvent(new CustomEvent('facehub:update-install-permission-required'));
  }
  return result;
}

export async function getUpdateStatus() {
  return NativeUpdater.status();
}

export async function retryUpdateInstall() {
  return installDownloadedUpdate();
}

export async function discardDownloadedUpdate() {
  return NativeUpdater.discard();
}

export function initializeFaceHUBUpdater() {
  App.addListener('appStateChange', ({ isActive }) => {
    if (!isActive) return;
    // Resume only checks availability. It never reopens the installer automatically.
    checkForUpdates().catch(error => console.warn('[FaceHUB] Update check on resume failed:', error));
  });
  checkForUpdates().catch(error => console.warn('[FaceHUB] Startup update check failed:', error));
  return { checkForUpdates, downloadUpdate, installDownloadedUpdate, retryUpdateInstall,
    getUpdateStatus, discardDownloadedUpdate };
}
