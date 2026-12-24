import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [turn, calls] = await Promise.all([
  readFile(new URL('../supabase/functions/messenger-turn-credentials/index.ts', import.meta.url), 'utf8'),
  readFile(new URL('../www/src/calls.js', import.meta.url), 'utf8')
]);

test('TURN credential endpoint authenticates with the active Supabase user session', () => {
  assert.match(turn, /admin\.auth\.getUser\(bearer\[1\]\)/);
  assert.doesNotMatch(turn, /securetoken\.google\.com|firebase_uid|FIREBASE_PROJECT_ID|jwtVerify/);
});

test('TURN credentials remain scoped to Supabase-authenticated users and server-side relay secrets', () => {
  assert.match(turn, /METERED_DOMAIN/);
  assert.match(turn, /METERED_CREDENTIAL_API_KEY/);
  assert.match(turn, /TURN_SHARED_SECRET/);
  assert.match(turn, /TURN_URLS/);
  assert.doesNotMatch(turn, /serviceRoleKey[^\n]*return|SUPABASE_SERVICE_ROLE_KEY[^\n]*jsonResponse/);
});

test('Messenger call client requests TURN credentials through Supabase Functions', () => {
  assert.match(calls, /supabase\.functions\.invoke\('messenger-turn-credentials'/);
  assert.match(calls, /loadRtcConfiguration\(\)/);
});
