import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../www/src/calls.js', import.meta.url), 'utf8');
const section = (startMarker, endMarker) => {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'expected source section: ' + startMarker);
  return source.slice(start, end);
};

test('incoming-call watcher rejects stale account and channel callbacks', () => {
  assert.ok(source.includes('let incomingCallWatcherGeneration = 0'));
  assert.ok(source.includes('watcherGeneration !== incomingCallWatcherGeneration'));
  assert.ok(source.includes('window.FaceHUB?.runtime?.session?.user?.id !== uid'));
  assert.ok(source.includes('generation !== incomingCallWatcherGeneration || incomingChannel !== channel'));
});

test('stopping incoming-call watcher dismisses prompt and stops ringtone', () => {
  const stop = section('export function stopWatchingIncomingCalls()', String.fromCharCode(10) + 'window.FaceHUB');
  for (const expected of [
    'incomingCallWatcherGeneration++',
    'cancelIncomingCallPrompt()',
    'stopCallTone()',
    'incomingChannel = null',
    'supabase.removeChannel(channel)'
  ]) assert.ok(stop.includes(expected), 'stop watcher must include ' + expected);
});

test('incoming call prompt releases its cancellation handle when settled', () => {
  assert.ok(source.includes('if (cancelIncomingCallPrompt === cancelPrompt) cancelIncomingCallPrompt = null'));
  assert.ok(source.includes("const cancelPrompt = () => finish('cancelled')"));
  assert.ok(source.includes("accept === 'cancelled'"));
});

test('busy incoming-call decline retries after signaling or database failure', () => {
  const helper = section('async function declineIncomingCall', String.fromCharCode(10) + 'async function handleIncomingCall');
  for (const expected of [
    'if (signalError) throw signalError',
    ".select('id').maybeSingle()",
    'if (error) throw error',
    'return !!data'
  ]) assert.ok(helper.includes(expected), 'decline helper must include ' + expected);
});

test('only one incoming prompt owns the cancellation handle', () => {
  const handler = section('async function handleIncomingCall', String.fromCharCode(10) + 'export function watchIncomingCalls');
  assert.ok(handler.includes('if (active || callSetupReservation || cancelIncomingCallPrompt)'));
  assert.ok(handler.includes('await declineIncomingCall(call, uid, watcherGeneration)'));
  assert.ok(source.includes('if (cancelIncomingCallPrompt === cancelPrompt) cancelIncomingCallPrompt = null'));
});

test('busy and missed-call mutations recheck account identity after signal delivery', () => {
  const helper = section('async function declineIncomingCall', String.fromCharCode(10) + 'async function handleIncomingCall');
  const signal = helper.indexOf("await supabase.from('call_signals').insert");
  const generationGuard = helper.indexOf('watcherGeneration !== incomingCallWatcherGeneration');
  const sessionGuard = helper.indexOf('window.FaceHUB?.runtime?.session?.user?.id !== uid');
  const update = helper.indexOf("supabase.from('call_sessions').update");
  assert.ok(signal >= 0 && generationGuard > signal && sessionGuard > generationGuard && update > sessionGuard);
});

test('incoming answer validates watcher generation and account before accepting', () => {
  const handler = section('async function handleIncomingCall', String.fromCharCode(10) + 'export function watchIncomingCalls');
  const guard = handler.indexOf('if (watcherGeneration !== incomingCallWatcherGeneration ||');
  const accountCheck = handler.indexOf('window.FaceHUB?.runtime?.session?.user?.id !== uid', guard);
  const answer = handler.indexOf('await answerCall(call.id, call.call_type)');
  assert.ok(guard >= 0 && accountCheck > guard && answer > accountCheck);
});

test('answerCall revalidates auth after reading the call and before accepting', () => {
  const fn = section('export async function answerCall', String.fromCharCode(10) + 'export async function finishCall');
  const callRead = fn.indexOf("await supabase.from('call_sessions').select('*')");
  const authRecheck = fn.indexOf('await supabase.auth.getUser()', callRead);
  const accountGuard = fn.indexOf('latestAuthData.user?.id !== user.id');
  const acceptance = fn.indexOf(".update({ status: 'accepted'");
  assert.ok(callRead >= 0 && authRecheck > callRead && accountGuard > authRecheck && acceptance > accountGuard);
  assert.ok(fn.includes(".eq('callee_id', user.id).eq('status', 'ringing')"));
});
