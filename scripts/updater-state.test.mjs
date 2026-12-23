import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareVersions, shouldRetrySavedUpdate, readDismissedUpdateKey,
  writeDismissedUpdateKey, isTrustedReleaseAssetUrl, parseReleaseChecksum
} from '../www/src/update-state.mjs';

test('compares semantic release versions numerically', () => {
  assert.equal(compareVersions('1.1.10', '1.1.9'), 1);
  assert.equal(compareVersions('v1.2.0', '1.2.0'), 0);
  assert.equal(compareVersions('1.1.3', '1.1.4'), -1);
});

test('accepts only the canonical HTTPS GitHub URL for the exact release asset', () => {
  const url = 'https://github.com/cedgroup-bot/FaceHUB/releases/download/v1.1.5/FaceHUB-v1.1.5-release.apk';
  assert.equal(isTrustedReleaseAssetUrl(url, '1.1.5', 'FaceHUB-v1.1.5-release.apk'), true);
  assert.equal(isTrustedReleaseAssetUrl('http://github.com/cedgroup-bot/FaceHUB/releases/download/v1.1.5/FaceHUB-v1.1.5-release.apk', '1.1.5', 'FaceHUB-v1.1.5-release.apk'), false);
  assert.equal(isTrustedReleaseAssetUrl(url.replace('github.com', 'evil.example'), '1.1.5', 'FaceHUB-v1.1.5-release.apk'), false);
  assert.equal(isTrustedReleaseAssetUrl(url.replace('/v1.1.5/', '/v1.1.4/'), '1.1.5', 'FaceHUB-v1.1.5-release.apk'), false);
  assert.equal(isTrustedReleaseAssetUrl(url + '?redirect=1', '1.1.5', 'FaceHUB-v1.1.5-release.apk'), false);
  assert.equal(isTrustedReleaseAssetUrl('javascript:alert(1)', '1.1.5', 'FaceHUB-v1.1.5-release.apk'), false);
});

test('accepts only a SHA-256 checksum bound to the exact versioned APK filename', () => {
  const digest = 'a'.repeat(64);
  assert.equal(parseReleaseChecksum(digest + '  FaceHUB-v1.1.5-release.apk', '1.1.5'), digest);
  assert.equal(parseReleaseChecksum(digest + ' *FaceHUB-v1.1.5-release.apk', '1.1.5'), digest);
  assert.throws(() => parseReleaseChecksum(digest + '  other.apk', '1.1.5'), /invalid format/);
  assert.throws(() => parseReleaseChecksum(digest + '  FaceHUB-v1.1.4-release.apk', '1.1.5'), /invalid format/);
  assert.throws(() => parseReleaseChecksum('not-a-digest  FaceHUB-v1.1.5-release.apk', '1.1.5'), /invalid format/);
});

test('does not trap the updater on an unverified or unreadable saved APK', () => {
  assert.equal(shouldRetrySavedUpdate({ savedUpdatePresent: true, pendingMetadataAvailable: false }, '1.1.5'), false);
  assert.equal(shouldRetrySavedUpdate({ savedUpdatePresent: true, pendingIdentityValid: false }, '1.1.5'), false);
  assert.equal(shouldRetrySavedUpdate({ savedUpdatePresent: true, savedUpdateVerified: false }, '1.1.5'), false);
});

test('retries a verified pending release when it is current or newer', () => {
  assert.equal(shouldRetrySavedUpdate({ savedUpdateVerified: true, pendingVersionName: '1.1.5' }, '1.1.5'), true);
  assert.equal(shouldRetrySavedUpdate({ savedUpdateVerified: true, pendingVersionName: '1.1.6' }, '1.1.5'), true);
});

test('downloads a newer stable release instead of retrying an older pending APK', () => {
  assert.equal(shouldRetrySavedUpdate({ savedUpdateVerified: true, pendingVersionName: '1.1.4' }, '1.1.5'), false);
  assert.equal(shouldRetrySavedUpdate({ savedUpdateVerified: true }, '1.1.5'), false);
});

test('persists a dismissed update key and restores it after app restart', () => {
  const values = new Map();
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key)
  };
  writeDismissedUpdateKey(storage, 'release:v1.1.5');
  assert.equal(readDismissedUpdateKey(storage), 'release:v1.1.5');
});

test('clears persisted dismissal when the user manually checks again', () => {
  const values = new Map([['facehub.dismissed-update.v1', 'release:v1.1.5']]);
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key)
  };
  writeDismissedUpdateKey(storage, null);
  assert.equal(readDismissedUpdateKey(storage), null);
});

test('does not break updater when WebView storage is unavailable', () => {
  const brokenStorage = {
    getItem() { throw new Error('storage blocked'); },
    setItem() { throw new Error('storage blocked'); },
    removeItem() { throw new Error('storage blocked'); }
  };
  assert.equal(readDismissedUpdateKey(brokenStorage), null);
  assert.doesNotThrow(() => writeDismissedUpdateKey(brokenStorage, 'release:v1.1.5'));
});
