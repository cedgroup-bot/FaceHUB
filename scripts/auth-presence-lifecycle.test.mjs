import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../www/src/main.js', import.meta.url), 'utf8');

test('auth fallback keeps Messenger presence aligned when session confirmation fails', () => {
  const start = source.indexOf('function queueAuthEvent(event, session)');
  const end = source.indexOf('\n}\n\ntry {', start);
  assert.ok(start >= 0 && end > start, 'auth event handler must exist');
  const handler = source.slice(start, end);
  const accountFallback = handler.slice(handler.indexOf('if (eventUserId)'));
  const signOutFallback = handler.slice(handler.indexOf('runtime.session = null'));

  assert.match(accountFallback, /syncMessengerPresence\(eventUserId\)/);
  assert.match(signOutFallback, /syncMessengerPresence\(null\)/);
  assert.match(handler, /if \(eventGeneration !== authEventGeneration\) return/);
});
