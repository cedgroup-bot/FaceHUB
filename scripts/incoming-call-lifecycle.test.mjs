import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../www/src/calls.js', import.meta.url), 'utf8');

test('incoming-call watcher rejects stale account and channel callbacks', () => {
  assert.match(source, /let incomingCallWatcherGeneration = 0/);
  assert.match(source, /watcherGeneration !== incomingCallWatcherGeneration/);
  assert.match(source, /window\.FaceHUB\?\.runtime\?\.session\?\.user\?\.id !== uid/);
  assert.match(source, /generation !== incomingCallWatcherGeneration \|\| incomingChannel !== channel/);
});

test('stopping incoming-call watcher dismisses prompt and stops ringtone', () => {
  const start = source.indexOf('export function stopWatchingIncomingCalls()');
  const end = source.indexOf('\nwindow.FaceHUB', start);
  assert.ok(start >= 0 && end > start, 'stop watcher must exist');
  const stop = source.slice(start, end);
  assert.match(stop, /incomingCallWatcherGeneration\+\+/);
  assert.match(stop, /cancelIncomingCallPrompt\(\)/);
  assert.match(stop, /stopCallTone\(\)/);
  assert.match(stop, /supabase\.removeChannel\(channel\)/);
});

test('incoming call prompt releases its cancellation handle when settled', () => {
  assert.match(source, /if \(cancelIncomingCallPrompt === cancelPrompt\) cancelIncomingCallPrompt = null/);
  assert.match(source, /const cancelPrompt = \(\) => finish\('cancelled'\)/);
  assert.match(source, /accept === 'cancelled'/);
});

test('busy incoming-call decline can retry after signaling or database failure', () => {
  const start = source.indexOf('function handleIncomingCall');
  const end = source.indexOf('\nexport function watchIncomingCalls', start);
  const handler = source.slice(start, end);
  assert.match(handler, /if \(signalError\) \{\s*handledIncomingCalls\.delete\(call\.id\)/);
  assert.match(handler, /\.select\('id'\)\.maybeSingle\(\)/);
  assert.match(handler, /if \(error \|\| !declined\) \{\s*handledIncomingCalls\.delete\(call\.id\)/);
});
