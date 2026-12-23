import { registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';
import { compareVersions, shouldRetrySavedUpdate, readDismissedUpdateKey, writeDismissedUpdateKey, isTrustedReleaseAssetUrl, parseReleaseChecksum } from './update-state.mjs';

const NativeUpdater = registerPlugin('FaceHUBUpdater');
const OWNER = 'cedgroup-bot';
const REPO = 'FaceHUB';
let inFlightCheck = null;

let updatePanel;
let updatePanelMessage;
let updatePanelAction;
let activeUpdateKey = null;
function updateStorage() {
  try { return globalThis.localStorage; } catch { return null; }
}
let dismissedUpdateKey = readDismissedUpdateKey(updateStorage());

let updateButton;
function ensureUpdateButton() {
  if (updateButton || !document.body) return;
  updateButton = document.createElement('button');
  updateButton.type = 'button';
  updateButton.id = 'facehub-check-updates';
  updateButton.textContent = 'Update';
  updateButton.setAttribute('aria-label', 'Check for FaceHUB updates');
  Object.assign(updateButton.style, {
    position: 'fixed',
    right: '14px',
    bottom: 'calc(88px + env(safe-area-inset-bottom))',
    zIndex: '2147482998',
    border: '0',
    borderRadius: '999px',
    padding: '11px 16px',
    background: '#0755df',
    color: '#fff',
    boxShadow: '0 4px 18px rgba(0,0,0,.24)',
    font: '700 13px Arial,sans-serif',
    cursor: 'pointer'
  });
  updateButton.addEventListener('click', async () => {
    updateButton.disabled = true;
    const original = updateButton.textContent;
    updateButton.textContent = 'Checking…';
    try {
      await checkForUpdates({ force: true });
    } catch (error) {
      showUpdatePanel(error?.message || 'Could not check for updates. Check your connection and try again.', 'Check again',
        () => checkForUpdates({ force: true }), 'update-check-error');
    } finally {
      updateButton.disabled = false;
      updateButton.textContent = original;
    }
  });
  document.body.appendChild(updateButton);
}

function ensureUpdatePanel() {
  if (updatePanel || !document.body) return;
  updatePanel = document.createElement('section');
  updatePanel.setAttribute('role', 'status');
  updatePanel.setAttribute('aria-live', 'polite');
  Object.assign(updatePanel.style, {
    position: 'fixed', left: '16px', right: '16px', bottom: 'calc(16px + env(safe-area-inset-bottom))',
    zIndex: '2147483000', maxWidth: '520px', margin: '0 auto', padding: '16px',
    borderRadius: '16px', background: '#ffffff', color: '#172033',
    boxShadow: '0 8px 32px rgba(0,0,0,.24)', fontFamily: 'Arial,sans-serif',
    display: 'none'
  });
  const heading = document.createElement('strong');
  heading.textContent = 'FaceHUB update';
  heading.style.display = 'block';
  heading.style.fontSize = '16px';
  updatePanelMessage = document.createElement('p');
  updatePanelMessage.style.margin = '8px 0 12px';
  updatePanelMessage.style.fontSize = '14px';
  updatePanelAction = document.createElement('button');
  updatePanelAction.type = 'button';
  Object.assign(updatePanelAction.style, {
    border: '0', borderRadius: '10px', padding: '11px 16px',
    background: '#0755df', color: '#fff', fontWeight: '700', fontSize: '14px'
  });
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.textContent = 'Later';
  Object.assign(dismiss.style, {
    marginLeft: '8px', border: '0', background: 'transparent',
    color: '#354052', padding: '10px', fontSize: '14px'
  });
  dismiss.addEventListener('click', () => {
    dismissedUpdateKey = activeUpdateKey;
    writeDismissedUpdateKey(updateStorage(), dismissedUpdateKey);
    updatePanel.style.display = 'none';
  });
  updatePanel.append(heading, updatePanelMessage, updatePanelAction, dismiss);
  document.body.appendChild(updatePanel);
}

function showUpdatePanel(message, actionLabel, action, key = 'update') {
  activeUpdateKey = key;
  if (dismissedUpdateKey === key) return;
  ensureUpdatePanel();
  if (!updatePanel) return;
  updatePanelMessage.textContent = message;
  updatePanelAction.textContent = actionLabel;
  updatePanelAction.onclick = async () => {
    dismissedUpdateKey = null;
    updatePanelAction.disabled = true;
    try {
      await action();
    } catch (error) {
      updatePanelMessage.textContent = error?.message || 'The update operation failed. Please try again.';
      updatePanelAction.textContent = 'Try again';
    } finally {
      updatePanelAction.disabled = false;
    }
  };
  updatePanel.style.display = 'block';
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
  const apkName = `FaceHUB-v${version}-release.apk`;
  const checksumName = `${apkName}.sha256`;
  if (!isTrustedReleaseAssetUrl(apk.browser_download_url, version, apkName) ||
      !isTrustedReleaseAssetUrl(checksum.browser_download_url, version, checksumName)) {
    throw new Error('The release contains a non-canonical or untrusted APK/checksum asset URL.');
  }
  let sha256 = String(apk.digest || '').match(/^sha256:([a-f0-9]{64})$/i)?.[1]?.toLowerCase();
  if (!sha256) {
    const checksumResponse = await fetch(checksum.browser_download_url, { cache: 'no-store' });
    if (!checksumResponse.ok) throw new Error('Could not retrieve the release SHA-256 checksum.');
    sha256 = parseReleaseChecksum(await checksumResponse.text(), version);
  }
  return { tag, version, apkUrl: apk.browser_download_url, sha256, releaseUrl: release.html_url };
}

export async function checkForUpdates({ force = false } = {}) {
  if (inFlightCheck) return inFlightCheck;
  if (force) {
    dismissedUpdateKey = null;
    writeDismissedUpdateKey(updateStorage(), null);
  }
  inFlightCheck = (async () => {
    const release = await latestRelease();
    const installed = await NativeUpdater.status();
    const currentVersion = installed.currentVersionName || '0.0.0';
    const available = compareVersions(release.version, currentVersion) > 0;
    const pendingIsCurrentOrNewer = shouldRetrySavedUpdate(installed, release.version);
    const result = { available, currentVersion, latestVersion: release.version,
      releaseUrl: release.releaseUrl, tag: release.tag };
    if (pendingIsCurrentOrNewer) {
      const savedVersion = installed.pendingVersionName;
      const savedMessage = `FaceHUB ${savedVersion} is downloaded and its package identity and signing certificate are verified. Retry installation without downloading again.`;
      showUpdatePanel(savedMessage, 'Retry install', retryUpdateInstall, `pending:${savedVersion}`);
    } else if (available) {
      window.dispatchEvent(new CustomEvent('facehub:update-available', { detail: result }));
      showUpdatePanel(`A newer version (${release.version}) is available. Download and verify it before installation.`, 'Download update', downloadUpdate, `release:${release.tag}`);
    } else if (installed.savedUpdatePresent && installed.savedUpdateVerified !== true) {
      showUpdatePanel(
        'A saved update file could not be verified as a valid newer FaceHUB APK. Remove the unusable file; it will not be installed.',
        'Remove saved file',
        async () => {
          await discardDownloadedUpdate();
          await checkForUpdates({ force: true });
        },
        `unverified-pending:${release.tag}`
      );
    } else if (force) {
      window.dispatchEvent(new CustomEvent('facehub:update-current', { detail: result }));
      showUpdatePanel(`You're using the latest FaceHUB version (${currentVersion}).`, 'Check again', () => checkForUpdates({ force: true }), `current:${release.tag}`);
    }
    return result;
  })().finally(() => { inFlightCheck = null; });
  return inFlightCheck;
}

export async function downloadUpdate() {
  const release = await latestRelease();
  const installed = await NativeUpdater.status();
  if (compareVersions(release.version, installed.currentVersionName || '0.0.0') <= 0) {
    throw new Error('No newer stable FaceHUB release is available.');
  }
  const result = await NativeUpdater.downloadAndVerify({ url: release.apkUrl, sha256: release.sha256 });
  showUpdatePanel(`FaceHUB ${release.version} is downloaded and checksum-verified. Android will ask you to confirm installation.`, 'Install update', installDownloadedUpdate, `pending:${release.version}`);
  window.dispatchEvent(new CustomEvent('facehub:update-downloaded', {
    detail: { version: release.version, ...result }
  }));
  return { version: release.version, ...result };
}

export async function installDownloadedUpdate() {
  const status = await NativeUpdater.status();
  if (!status.downloaded && !status.savedUpdatePresent) throw new Error('No verified update is saved. Download the update first.');
  const result = await NativeUpdater.install();
  if (result?.permissionRequired) {
    showUpdatePanel('Allow FaceHUB to install unknown apps in Android settings, then return here and retry. The verified APK is kept.', 'Retry install', retryUpdateInstall, `pending:${status.pendingVersionName || 'saved'}`);
    window.dispatchEvent(new CustomEvent('facehub:update-install-permission-required'));
  } else if (result?.installerLaunched) {
    showUpdatePanel('Android installer opened. If you cancel or installation fails, return and retry. The verified APK is retained.', 'Retry install', retryUpdateInstall, `pending:${status.pendingVersionName || 'saved'}`);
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
  ensureUpdateButton();
  App.addListener('appStateChange', ({ isActive }) => {
    if (!isActive) return;
    // Resume only checks availability. It never reopens the installer automatically.
    checkForUpdates().catch(error => console.warn('[FaceHUB] Update check on resume failed:', error));
  });
  checkForUpdates().catch(error => console.warn('[FaceHUB] Startup update check failed:', error));
  return { checkForUpdates, downloadUpdate, installDownloadedUpdate, retryUpdateInstall,
    getUpdateStatus, discardDownloadedUpdate };
}
