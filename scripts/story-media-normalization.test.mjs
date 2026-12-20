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
const attachedSource = extractFunction(html, 'function fhIsElementAttached(element)');
const isAttached = vm.runInNewContext('(' + attachedSource.replace(/^function fhIsElementAttached/, 'function') + ')', {
  document: { documentElement: { contains: element => element.parentNode != null } }
});

test('supports older WebViews without Node.isConnected', () => {
  const legacyElement = { parentNode: {} };
  assert.equal(isAttached(legacyElement), true);
  legacyElement.parentNode = null;
  assert.equal(isAttached(legacyElement), false);
});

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


function extractFunction(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `missing function: ${signature}`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  assert.fail(`unterminated function: ${signature}`);
}

const retrySource = extractFunction(html, 'async function retrySavedMedia(element, storagePath)');
const sameSessionSource = extractFunction(html, 'function fhIsSameMediaSession(expectedUserId, currentUserId)');
const attachedFunctionSource = extractFunction(html, 'function fhIsElementAttached(element)');
const makeRetryHarness = (initialUserId, refreshMediaUrl) => {
  const context = {
    window: { FaceHUB: { runtime: { session: { user: { id: initialUserId } } }, api: { refreshMediaUrl } } },
    console: { warn() {}, error() {} },
    document: { createElement(tagName) { return { tagName: tagName.toUpperCase(), dataset: {}, isConnected: true, className: '', replaceWith() {} }; } },
    showSavedMediaRetry() {},
    openLightbox() {}
  };
  context.fhIsSameMediaSession = vm.runInNewContext(`(${sameSessionSource.replace(/^function fhIsSameMediaSession/, 'function')})`);
  context.fhIsElementAttached = vm.runInNewContext(`(${attachedFunctionSource.replace(/^function fhIsElementAttached/, 'function')})`, context);
  context.retry = vm.runInNewContext(`(${retrySource.replace(/^async function retrySavedMedia/, 'async function')})`, context);
  return context;
};

test('pending refresh cannot replace media after the account switches', async () => {
  let resolveRefresh;
  let replacements = 0;
  const pending = new Promise(resolve => { resolveRefresh = resolve; });
  const harness = makeRetryHarness('user-a', () => pending);
  const element = {
    tagName: 'BUTTON', dataset: {}, className: '', isConnected: true,
    replaceWith() { replacements++; this.isConnected = false; }
  };
  const retry = harness.retry(element, 'stories/user-a/photo.jpg');
  assert.equal(element.dataset.mediaRetrying, 'true');
  harness.window.FaceHUB.runtime.session.user.id = 'user-b';
  element.isConnected = false;
  resolveRefresh('https://example.invalid/fresh-a.jpg');
  await retry;
  assert.equal(replacements, 0);
  assert.equal(element.dataset.mediaRetrying, 'true', 'stale cleanup must not mutate detached UI');
});

test('pending refresh after sign-out does not replace media or touch detached UI', async () => {
  let resolveRefresh;
  const pending = new Promise(resolve => { resolveRefresh = resolve; });
  const harness = makeRetryHarness('user-a', () => pending);
  let replacements = 0;
  const element = {
    tagName: 'BUTTON', dataset: {}, className: '', isConnected: true,
    replaceWith() { replacements++; this.isConnected = false; }
  };
  const retry = harness.retry(element, 'stories/user-a/photo.jpg');
  harness.window.FaceHUB.runtime.session = null;
  element.isConnected = false;
  resolveRefresh('https://example.invalid/fresh-a.jpg');
  await retry;
  assert.equal(replacements, 0);
  assert.equal(element.dataset.mediaRetrying, 'true');
});

test('a same-account failed refresh retains a usable retry control', async () => {
  const harness = makeRetryHarness('user-a', async () => { throw new Error('network unavailable'); });
  let retryShown = 0;
  harness.showSavedMediaRetry = () => { retryShown++; };
  const element = {
    tagName: 'IMG', dataset: {}, className: 'story-image', isConnected: true,
    parentNode: {}, replaceWith() {}
  };
  await harness.retry(element, 'stories/user-a/photo.jpg');
  assert.equal(retryShown, 1);
  assert.equal(element.dataset.mediaRetrying, 'false');
});
