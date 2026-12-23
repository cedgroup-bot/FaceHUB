import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../www/src/backend.js', import.meta.url), 'utf8');

test('Realtime notifications verify the active account before publishing results', () => {
  const start = source.indexOf('export function watchNotifications(recipientId, onNotifications)');
  const end = source.indexOf('\nexport ', start + 12);
  assert.ok(start >= 0 && end > start, 'notification watcher must exist');
  const watcher = source.slice(start, end);
  assert.match(watcher, /await supabase\.auth\.getUser\(\)/);
  assert.match(watcher, /authData\.user\.id !== recipientId/);
  assert.ok(watcher.indexOf('authData.user.id !== recipientId') < watcher.indexOf('await loadNotifications()'),
    'account identity must be checked before loading notification data');
  assert.match(watcher, /!active \\|\\| generation !== refreshGeneration/);
  assert.match(watcher, /latestAuthData\.user\.id !== recipientId/);
  assert.ok(watcher.indexOf('await loadNotifications()') < watcher.indexOf('await supabase.auth.getUser()', watcher.indexOf('await loadNotifications()')),
    'account identity must be rechecked after the notification query');
  assert.match(watcher, /refreshGeneration\+\+/);
});
