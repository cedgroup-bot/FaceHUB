import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../www/src/calls.js', import.meta.url), 'utf8');

test('call cleanup detaches local and remote media before releasing streams', () => {
  const start = source.indexOf('async function cleanup(expectedCall = active)');
  const end = source.indexOf('\\nexport async function startCall', start);
  assert.ok(start >= 0 && end > start, 'identity-scoped cleanup function must exist');
  const cleanup = source.slice(start, end);
  assert.match(cleanup, /element\\.pause\\(\\)/);
  assert.match(cleanup, /element\\.srcObject = null/);
  assert.match(cleanup, /element\\.load\\?\\.\\(\\)/);
  assert.match(cleanup, /const streams = \\[localStream, remoteStream\\]/);
  assert.match(cleanup, /track\\.stop\\(\\)/);
  assert.ok(cleanup.indexOf('element.srcObject = null') < cleanup.indexOf('track.stop()'),
    'media elements must detach before tracks stop');
});

test('signaling-channel failure cannot prevent peer and media cleanup', () => {
  const start = source.indexOf('async function cleanup(expectedCall = active)');
  const end = source.indexOf('\\nexport async function startCall', start);
  const cleanup = source.slice(start, end);
  assert.match(cleanup, /try \\{ await supabase\\.removeChannel\\(channel\\); \\}/);
  assert.match(cleanup, /const peer = call\\.pc/);
  assert.match(cleanup, /peer\\.ontrack = null/);
  assert.match(cleanup, /peer\\.onicecandidate = null/);
  assert.match(cleanup, /peer\\.close\\(\\)/);
  assert.ok(cleanup.indexOf('peer.close()') < cleanup.indexOf('await supabase.removeChannel(channel)'),
    'peer teardown must happen before channel removal is awaited');
});

test('call teardown resets call state and camera-switch guard', () => {
  const start = source.indexOf('async function cleanup(expectedCall = active)');
  const end = source.indexOf('\\nexport async function startCall', start);
  const cleanup = source.slice(start, end);
  assert.match(cleanup, /active = null/);
  assert.match(cleanup, /pendingIce = \\[\\]/);
  assert.match(cleanup, /cameraSwitchInProgress = false/);
  assert.match(cleanup, /hideCall\\(\\)/);
});
