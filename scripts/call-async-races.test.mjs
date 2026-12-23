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

test('caller setup failures cannot tear down a replacement call', () => {
  const start = source.indexOf('export async function startCall');
  const end = source.indexOf('\nexport async function answerCall', start);
  const fn = source.slice(start, end);
  assert.match(fn, /callState = \{ id: call\.id/);
  assert.match(fn, /callState\.peerName = await resolveUserDisplayName/);
  assert.match(fn, /if \(active !== callState\) throw new Error/);
  assert.match(fn, /await publish\('offer', offer, callState\.id\)/);
  assert.match(fn, /if \(callState && active === callState\) \{\s*await finishCall\('failed'\)/);
});

test('callee setup failures cannot tear down a replacement call', () => {
  const start = source.indexOf('export async function answerCall');
  const end = source.indexOf('\nexport async function finishCall', start);
  const fn = source.slice(start, end);
  assert.match(fn, /callState = \{ id: call\.id/);
  assert.match(fn, /callState\.peerName = await resolveUserDisplayName/);
  assert.match(fn, /if \(active !== callState\) throw new Error/);
  assert.match(fn, /if \(callState && active === callState\) \{\s*await finishCall\('failed'\)/);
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
  assert.ok(fn.includes("notify('Call ended.'); await cleanup(call)"), 'end signals must clean up the captured call');
});

test('call teardown releases only its own resources before awaiting channel removal', () => {
  const start = source.indexOf('async function cleanup(expectedCall = active)');
  const end = source.indexOf('\nexport async function startCall', start);
  const fn = source.slice(start, end);
  assert.ok(start >= 0 && end > start, 'identity-scoped cleanup must be present');
  assert.match(fn, /if \(!expectedCall \|\| active !== expectedCall\) return/);
  assert.ok(fn.indexOf('active = null') < fn.indexOf('await supabase.removeChannel(channel)'));
  assert.ok(fn.indexOf('peer.close()') < fn.indexOf('await supabase.removeChannel(channel)'));
  assert.ok(fn.indexOf('track.stop()') < fn.indexOf('await supabase.removeChannel(channel)'));
  assert.match(fn, /const streams = \[localStream, remoteStream\]/);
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


test('caller and callee reserve the single call slot before their first await', () => {
  const helperStart = source.indexOf('function claimCallSetup()');
  const helperEnd = source.indexOf('export async function startCall', helperStart);
  const helper = source.slice(helperStart, helperEnd);
  assert.match(helper, /if \(active \|\| callSetupReservation\) throw/);
  assert.match(helper, /callSetupReservation = reservation/);
  assert.match(helper, /if \(callSetupReservation === reservation\) callSetupReservation = null/);

  for (const [name, next] of [
    ['startCall', 'export async function answerCall'],
    ['answerCall', 'export async function finishCall']
  ]) {
    const start = source.indexOf(`export async function ${name}`);
    const end = source.indexOf(`\n${next}`, start);
    const fn = source.slice(start, end);
    assert.ok(start >= 0 && end > start, `${name} must be present`);
    assert.match(fn, /^export async function \w+\([^]*?\) \{\n  const reservation = claimCallSetup\(\);/);
    assert.ok(fn.indexOf('claimCallSetup()') < fn.indexOf('await '), `${name} must claim before yielding`);
    assert.match(fn, /finally \{\n    releaseCallSetup\(reservation\);/);
  }
});

test('incoming calls treat an in-progress outgoing or answer setup as busy', () => {
  const start = source.indexOf('async function handleIncomingCall(');
  const end = source.indexOf('\n  const caller = await resolveUserDisplayName', start);
  const fn = source.slice(start, end);
  assert.match(fn, /if \(active \|\| callSetupReservation \|\| cancelIncomingCallPrompt\)/);
});

test('a callee acceptance is rolled back if setup fails before active ownership is installed', () => {
  const start = source.indexOf('export async function answerCall');
  const end = source.indexOf('\nexport async function finishCall', start);
  const fn = source.slice(start, end);
  assert.match(fn, /acceptedCall = true/);
  assert.match(fn, /else if \(acceptedCall\)/);
  assert.match(fn, /status: 'failed'/);
  assert.match(fn, /\.eq\('id', callId\)\.eq\('status', 'accepted'\)/);
});


test('concurrent terminal events share one call termination promise', () => {
  const start = source.indexOf('export async function finishCall');
  const end = source.indexOf('\nfunction requestIncomingCallAnswer', start);
  const fn = source.slice(start, end);
  assert.ok(start >= 0 && end > start, 'finishCall must be present');
  assert.match(fn, /return runCallTerminationOnce\(call, async \(\) => \{/);
  assert.match(fn, /await cleanup\(call\)/);
  // Promise single-flight behavior is exercised by call-termination-runtime.test.mjs.
  assert.match(fn, /runCallTerminationOnce\(call, async \(\) => \{/);
  assert.match(fn, /publish\('end', \{\}, call\.id\)/);
});
