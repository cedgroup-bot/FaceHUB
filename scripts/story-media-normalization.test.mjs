import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../www/index.html', import.meta.url), 'utf8');
const match = html.match(/function fhNormalizeStoryMedia\(x\)\{[^\n]+\}/);
assert.ok(match, 'Story media normalizer must exist in the browser application');
const normalize = vm.runInNewContext('(' + match[0].replace(/^function fhNormalizeStoryMedia/, 'function') + ')');

test('preserves normalized media path when URL is expired or unavailable', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(normalize({
    media: { type: 'image', url: null, storagePath: 'stories/user/photo.jpg' }
  }))), { type: 'image', url: null, storagePath: 'stories/user/photo.jpg' });
});

test('recovers an explicit legacy media_path without guessing from the signed URL', () => {
  const result = normalize({ media_url: 'https://example.invalid/expired?token=x', media_path: 'stories/user/old.jpg' });
  assert.equal(result.url, 'https://example.invalid/expired?token=x');
  assert.equal(result.storagePath, 'stories/user/old.jpg');
});

test('accepts explicit storagePath from older client-shaped records', () => {
  const result = normalize({ url: 'https://example.invalid/expired', storagePath: 'stories/user/clip.mp4' });
  assert.equal(result.storagePath, 'stories/user/clip.mp4');
  assert.equal(result.type, 'image');
});

test('does not infer a Storage path from a URL-only legacy record', () => {
  const result = normalize({ media_url: 'https://example.invalid/expired?token=x' });
  assert.equal(result.url, 'https://example.invalid/expired?token=x');
  assert.equal(result.storagePath, null);
});

test('preserves text Stories and normalized media metadata', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(normalize({ media_type: 'text' }))), { type: 'text' });
  const result = normalize({ media: { type: 'video', url: 'signed', custom: true }, media_path: 'stories/u/v.mp4' });
  assert.equal(result.type, 'video');
  assert.equal(result.custom, true);
  assert.equal(result.storagePath, 'stories/u/v.mp4');
});

const sessionMatch = html.match(/function fhIsSameMediaSession\(expectedUserId, currentUserId\)\s*\{[^}]+\}/);
assert.ok(sessionMatch, 'Story retry session guard must exist in the browser application');
const sameSession = vm.runInNewContext('(' + sessionMatch[0].replace(/^function fhIsSameMediaSession/, 'function') + ')');

test('allows a retry only while the same authenticated account remains active', () => {
  assert.equal(sameSession('user-a', 'user-a'), true);
  assert.equal(sameSession('user-a', 'user-b'), false);
  assert.equal(sameSession('user-a', null), false);
  assert.equal(sameSession(null, null), false);
  assert.equal(sameSession('', ''), false);
});

test('guards asynchronous media load and error callbacks against account changes', () => {
  assert.match(html, /media\.onerror\s*=\s*\(\)\s*=>\s*\{\s*if \(!fhIsSameMediaSession\(/);
  assert.match(html, /media\.onload\s*=\s*\(\)\s*=>\s*\{\s*if \(fhIsSameMediaSession\(/);
});
