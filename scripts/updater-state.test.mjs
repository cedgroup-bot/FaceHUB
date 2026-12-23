import test from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, shouldRetrySavedUpdate } from '../www/src/update-state.mjs';

test('compares semantic release versions numerically', () => {
  assert.equal(compareVersions('1.1.10', '1.1.9'), 1);
  assert.equal(compareVersions('v1.2.0', '1.2.0'), 0);
  assert.equal(compareVersions('1.1.3', '1.1.4'), -1);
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
