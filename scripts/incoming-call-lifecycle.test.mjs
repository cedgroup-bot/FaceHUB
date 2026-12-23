import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../www/src/calls.js', import.meta.url), 'utf8');

test('incoming-call watcher rejects stale account and channel callbacks', () => {
  assert.match(source, /let incomingCallWatcherGeneration = 0/);
  assert.match(source, /watcherGeneration !== incomingCallWatcherGeneration/);
  assert.match(source, /window\\.FaceHUB\\?\\.runtime\\?\\.session\\?\\.user\\?\\.id !== uid/);
  assert.match(source, /generation !== incomingCallWatcherGeneration \\|\\| incomingChannel !== channel/);
});

test('stopping incoming-call watcher dismisses prompt and stops ringtone', () => {
  const start = source.indexOf('export function stopWatchingIncomingCalls()');
  const end = source.indexOf('\\nwindow.FaceHUB', start);
  assert.ok(start >= 0 && end > start, 'stop watcher must exist');
  const stop = source.slice(start, end);
  assert.match(stop, /incomingCallWatcherGeneration\\+\\+/);
  assert.match(stop, /cancelIncomingCallPrompt\\(\\)/);
  assert.match(stop, /stopCallTone\\(\\)/);
  assert.match(stop, /supabase\\.removeChannel\\(channel\\)/);
});

test('incoming call prompt releases its cancellation handle when settled', () => {
  assert.match(source, /if \\(cancelIncomingCallPrompt === cancelPrompt\\) cancelIncomingCallPrompt = null/);
  assert.match(source, /const cancelPrompt = \\(\\) => finish\\('cancelled'\\)/);
  assert.match(source, /accept === 'cancelled'/);
});

test('busy incoming-call decline can retry after signaling or database failure', () => {
  const start = source.indexOf('async function declineIncomingCall');
  const end = source.indexOf('\\nasync function handleIncomingCall', start);
  const helper = source.slice(start, end);
  assert.ok(start >= 0 && end > start, 'centralized decline helper must exist');
  assert.match(helper, /if \\(signalError\\) throw signalError/);
  assert.match(helper, /\\.select\\('id'\\)\\.maybeSingle\\(\\)/);
  assert.match(helper, /if \\(error\\) throw error/);
  assert.match(helper, /return !!data/);
});

test('only one incoming prompt can own the prompt cancellation handle', () => {
  const start = source.indexOf('async function handleIncomingCall');
  const end = source.indexOf('\\nexport function watchIncomingCalls', start);
  const handler = source.slice(start, end);
  assert.ok(start >= 0 && end > start, 'incoming-call handler must exist');
  assert.match(handler, /if \\(active \\|\\| cancelIncomingCallPrompt\\)/);
  assert.match(handler, /await declineIncomingCall\\(call, uid, watcherGeneration\\)/);
  assert.match(source, /if \\(cancelIncomingCallPrompt === cancelPrompt\\) cancelIncomingCallPrompt = null/);
});

test('busy and missed-call updates recheck account identity after signal delivery', () => {
  const start = source.indexOf('async function declineIncomingCall');
  const end = source.indexOf('\\nasync function handleIncomingCall', start);
  const helper = source.slice(start, end);
  assert.match(helper, /await supabase\\.from\\('call_signals'\\)\\.insert/);
  assert.match(helper, /watcherGeneration !== incomingCallWatcherGeneration/);
  assert.match(helper, /window\\.FaceHUB\\?\\.runtime\\?\\.session\\?\\.user\\?\\.id !== uid/);
  assert.ok(helper.indexOf("await supabase.from('call_signals').insert") < helper.indexOf('watcherGeneration !== incomingCallWatcherGeneration'));
  assert.ok(helper.indexOf('watcherGeneration !== incomingCallWatcherGeneration') < helper.indexOf("supabase.from('call_sessions').update"));
});

test('incoming call answer is checked against the watcher account before acceptance', () => {
  const start = source.indexOf('async function handleIncomingCall');
  const end = source.indexOf('\\nexport function watchIncomingCalls', start);
  const handler = source.slice(start, end);
  assert.match(handler, /if \\(watcherGeneration !== incomingCallWatcherGeneration \\|\\|\\s*window\\.FaceHUB\\?\\.runtime\\?\\.session\\?\\.user\\?\\.id !== uid\\) return;\\s*await answerCall/);
});

test('answerCall revalidates the authenticated account after loading the call row', () => {
  const start = source.indexOf('async function answerCall');
  const end = source.indexOf('\\nexport async function finishCall', start);
  const fn = source.slice(start, end);
  assert.ok(start >= 0 && end > start, 'answerCall implementation must exist');
  assert.match(fn, /await supabase\\.auth\\.getUser\\(\\)/);
  assert.match(fn, /latestAuthData\\.user\\?\\.id !== user\\.id/);
  const callReadIndex = fn.indexOf("await supabase.from('call_sessions').select('*')");
  const authRecheckIndex = fn.indexOf('await supabase.auth.getUser()', callReadIndex);
  const accountGuardIndex = fn.indexOf('latestAuthData.user?.id !== user.id');
  const acceptanceUpdateIndex = fn.indexOf(".update({ status: 'accepted'");
  assert.ok(callReadIndex >= 0 && authRecheckIndex > callReadIndex,
    'the current auth identity must be re-read after the call row');
  assert.ok(accountGuardIndex > authRecheckIndex && accountGuardIndex < acceptanceUpdateIndex,
    'the account mismatch guard must run before accepting the call');
  assert.ok(acceptanceUpdateIndex > accountGuardIndex,
    'call acceptance must occur only after the account guard');
  assert.match(fn.slice(acceptanceUpdateIndex), /\\.eq\\('callee_id', user\\.id\\)\\.eq\\('status', 'ringing'\\)/);
});
