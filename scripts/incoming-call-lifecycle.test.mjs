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
  const end = source.indexOf('export function watchIncomingCalls', start);
  const handler = source.slice(start, end);
  const guard = handler.indexOf('if (watcherGeneration !== incomingCallWatcherGeneration ||');
  const accountCheck = handler.indexOf('window.FaceHUB?.runtime?.session?.user?.id !== uid', guard);
  const answer = handler.indexOf('await answerCall(call.id, call.call_type)');
  assert.ok(guard >= 0 && accountCheck > guard && answer > accountCheck,
    'the watcher generation and current account must be checked before answering');
});

test('answerCall revalidates the authenticated account after loading the call row', () => {
  const start = source.indexOf('export async function answerCall');
  const end = source.indexOf('export async function finishCall', start);
  const fn = source.slice(start, end);
  assert.ok(start >= 0 && end > start, 'answerCall implementation must exist');
  const callRead = fn.indexOf("await supabase.from('call_sessions').select('*')");
  const authRecheck = fn.indexOf('await supabase.auth.getUser()', callRead);
  const accountGuard = fn.indexOf('latestAuthData.user?.id !== user.id');
  const acceptanceUpdate = fn.indexOf(".update({ status: 'accepted'");
  assert.ok(callRead >= 0 && authRecheck > callRead,
    'auth identity must be re-read after the call row is loaded');
  assert.ok(accountGuard > authRecheck && accountGuard < acceptanceUpdate,
    'account mismatch must be rejected before call acceptance');
  assert.ok(acceptanceUpdate > accountGuard);
  assert.ok(fn.includes(".eq('callee_id', user.id).eq('status', 'ringing')"),
    'acceptance must remain scoped to the authenticated callee and ringing state');
});
