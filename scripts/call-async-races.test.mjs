import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../www/src/calls.js', import.meta.url), 'utf8');

test('camera switch is bound to the call and stream that initiated it', () => {
  const start = source.indexOf('async function switchCallCamera()');
  const end = source.indexOf('\nasync function createPeerConnection()', start);
  const fn = source.slice(start, end);
  assert.match(fn, /const callAtStart = active/);
  assert.match(fn, /const callIdAtStart = active\.id/);
  assert.match(fn, /const peerAtStart = active\.pc/);
  assert.match(fn, /const streamAtStart = localStream/);
  assert.match(fn, /active !== callAtStart \|\| active\?\.id !== callIdAtStart \|\| active\?\.pc !== peerAtStart \|\| localStream !== streamAtStart/);
  assert.match(fn, /await sender\.replaceTrack\(currentTrack\)/);
});

test('caller setup failures after session creation run full call teardown', () => {
  const start = source.indexOf('export async function startCall');
  const end = source.indexOf('\nexport async function answerCall', start);
  const fn = source.slice(start, end);
  assert.ok(fn.indexOf('try {') < fn.indexOf('active.peerName = await resolveUserDisplayName'));
  assert.match(fn, /catch \(error\) \{\s*await finishCall\('failed'\)/);
});

test('callee setup failures after accepting a session run full call teardown', () => {
  const start = source.indexOf('export async function answerCall');
  const end = source.indexOf('\nexport async function finishCall', start);
  const fn = source.slice(start, end);
  assert.ok(fn.indexOf('try {') < fn.indexOf('active.peerName = await resolveUserDisplayName'));
  assert.match(fn, /catch \(error\) \{\s*await finishCall\('failed'\)/);
});

test('async signaling callbacks stay bound to the call and peer that received the signal', () => {
  const start = source.indexOf('async function handleSignal(signal, expectedCallId = active?.id)');
  const end = source.indexOf('\nasync function attachSignalListener()', start);
  const fn = source.slice(start, end);
  assert.ok(start >= 0 && end > start, 'call signal handler must be present');
  assert.match(fn, /const call = active/);
  assert.match(fn, /const isCurrent = \(\) => active === call && active\?\.id === expectedCallId/);
  assert.match(fn, /const peer = call\.pc/);
  assert.match(fn, /if \(!isCurrent\(\) \|\| call\.pc !== peer\) return;/);
  assert.match(fn, /await publish\('answer', answer, expectedCallId\)/);
  assert.match(fn, /if \(!isCurrent\(\)\) return;\s*notify\\('Call ended\\.'\\); await cleanup\\(call\\)/);
});

test('call teardown releases only its own resources before awaiting channel removal', () => {
  const start = source.indexOf('async function cleanup(expectedCall = active)');
  const end = source.indexOf('\nexport async function startCall', start);
  const fn = source.slice(start, end);
  assert.ok(start >= 0 && end > start, 'identity-scoped cleanup must be present');
  assert.match(fn, /if \(!expectedCall \|\| active !== expectedCall\) return/);
  assert.ok(fn.indexOf('active = null') < fn.indexOf('await supabase.removeChannel(channel)'),
    'active ownership must be released before asynchronous channel removal');
  assert.ok(fn.indexOf('peer.close()') < fn.indexOf('await supabase.removeChannel(channel)'),
    'peer connection must close before asynchronous channel removal');
  assert.ok(fn.indexOf('track.stop()') < fn.indexOf('await supabase.removeChannel(channel)'),
    'local and remote media tracks must stop before asynchronous channel removal');
  assert.match(fn, /const streams = \[localStream, remoteStream\]/);
  assert.match(fn, /await supabase\.removeChannel\(channel\)/);
});

test('finishCall passes its captured call identity into teardown', () => {
  const start = source.indexOf('export async function finishCall');
  const end = source.indexOf('\nfunction requestIncomingCallAnswer', start);
  const fn = source.slice(start, end);
  assert.match(fn, /const call = active/);
  assert.match(fn, /await cleanup\(call\)/);
});

test('call signaling subscription and history replay cannot outlive their owning call', () => {
  const start = source.indexOf('async function attachSignalListener()');
  const end = source.indexOf('\nasync function refreshTurnCredentials', start);
  const fn = source.slice(start, end);
  assert.ok(start >= 0 && end > start, 'call signaling attachment must be present');
  assert.match(fn, /const call = active/);
  assert.match(fn, /if \(active !== call\) throw new Error/);
  assert.match(fn, /handleSignal\(signal, call\.id\)/);
  assert.match(fn, /if \(active !== call \|\| signalChannel !== channel\) return/);
  assert.match(fn, /\.eq\('call_id', call\.id\)/);
});

test('call tone startup cannot leave an interval alive after teardown', () => {
  const start = source.indexOf('async function startCallTone(mode)');
  const end = source.indexOf('\nconst stunIceServers', start);
  const fn = source.slice(start, end);
  assert.match(fn, /const context = ringtoneContext;\s*await context\.resume\(\);/);
  assert.match(fn, /if \(ringtoneContext !== context \|\| context\.state === 'closed'\) return false/);
});

test('TURN credential refresh cannot mutate a replacement call peer', () => {
  const start = source.indexOf('async function refreshTurnCredentials()');
  const end = source.indexOf('\nfunction scheduleTurnRefresh', start);
  const fn = source.slice(start, end);
  assert.match(fn, /const call = active/);
  assert.match(fn, /const peer = call\?\.pc/);
  assert.match(fn, /const isCurrent = \(\) => active === call && call\.pc === peer/);
  assert.match(fn, /if \(!isCurrent\(\)\) return/);
  assert.match(fn, /await publish\('offer', offer, call\.id\)/);
});
