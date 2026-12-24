import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const main = readFileSync(new URL('../www/src/main.js', import.meta.url), 'utf8');
const backend = readFileSync(new URL('../www/src/backend.js', import.meta.url), 'utf8');

test('Messenger presence failures invalidate optimistic lifecycle state and schedule bounded retries', () => {
  assert.match(backend, /facehub:messenger-presence-failed/);
  assert.match(backend, /detail: \{ userId, status \}/);
  assert.match(main, /function scheduleMessengerPresenceRetry\(userId\)/);
  assert.match(main, /messengerPresenceRetryDelays = \[1000, 2000, 4000, 8000, 16000, 30000\]/);
  assert.match(main, /appliedMessengerPresence = Symbol\('presence-retry'\)/);
  assert.match(main, /syncMessengerPresence\(userId, true\)/);
});

test('presence retry is cancelled on inactive state and reset after successful subscription', () => {
  assert.match(main, /if \(!desiredMessengerPresence\) cancelMessengerPresenceRetry\(true\)/);
  assert.match(main, /facehub:messenger-presence-subscribed/);
  assert.match(main, /cancelMessengerPresenceRetry\(true\)/);
  assert.match(main, /userId !== runtime\.session\?\.user\?\.id/);
  assert.match(main, /document\.visibilityState !== 'visible'/);
  assert.match(main, /!navigator\.onLine/);
});

test('failed channel is released after failure notification', () => {
  const failure = backend.indexOf("facehub:messenger-presence-failed");
  const cleanup = backend.indexOf('stopMessengerPresence().catch', failure);
  assert.ok(failure >= 0 && cleanup > failure);
});
