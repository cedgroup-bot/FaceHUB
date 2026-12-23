import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../www/src/backend.js', import.meta.url), 'utf8');

test('conversation Realtime watcher binds refreshes to the opening account', () => {
  const start = source.indexOf('export function watchConversationMessages(conversationId, onMessages)');
  const end = source.indexOf('\nexport ', start + 12);
  assert.ok(start >= 0 && end > start, 'conversation watcher must exist');
  const watcher = source.slice(start, end);
  assert.match(watcher, /watcherUserIdPromise = supabase\.auth\.getSession\(\)/);
  assert.match(watcher, /beforeData\.session\?\.user\?\.id !== watcherUserId/);
  assert.match(watcher, /afterData\.session\?\.user\?\.id === watcherUserId/);
  assert.match(watcher, /active && generation === refreshGeneration/);
  assert.ok(watcher.indexOf('await loadMessages(conversationId)') < watcher.indexOf('afterData.session?.user?.id === watcherUserId'),
    'account identity must be rechecked after message retrieval');
});
