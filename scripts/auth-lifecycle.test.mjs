import test from 'node:test';
import assert from 'node:assert/strict';
import { signOutWithBestEffortCleanup } from '../www/src/auth-lifecycle.js';

test('signs out even when remote push cleanup fails', async () => {
  let signedOut = false, reported = false;
  const result = await signOutWithBestEffortCleanup({ cleanup: async () => { throw new Error('network unavailable'); }, signOut: async () => { signedOut = true; return 'signed-out'; }, onCleanupError: () => { reported = true; } });
  assert.equal(result, 'signed-out'); assert.equal(signedOut, true); assert.equal(reported, true);
});

test('continues sign-out when push cleanup exceeds its timeout', async () => {
  let signedOut = false, reported = false;
  await signOutWithBestEffortCleanup({ cleanup: () => new Promise(() => {}), signOut: async () => { signedOut = true; }, onCleanupError: () => { reported = true; }, timeoutMs: 5 });
  assert.equal(signedOut, true); assert.equal(reported, true);
});

test('does not hide a genuine Supabase local sign-out failure', async () => {
  await assert.rejects(() => signOutWithBestEffortCleanup({ cleanup: async () => {}, signOut: async () => { throw new Error('local storage failure'); } }), /local storage failure/);
});

test('signs out immediately when no native push cleanup is configured', async () => {
  let signedOut = false;
  await signOutWithBestEffortCleanup({ signOut: async () => { signedOut = true; } });
  assert.equal(signedOut, true);
});

test('cleanup reporting callback cannot block local sign-out', async () => {
  let signedOut = false;
  await signOutWithBestEffortCleanup({
    cleanup: async () => { throw new Error('offline'); },
    signOut: async () => { signedOut = true; },
    onCleanupError: () => { throw new Error('logger failed'); }
  });
  assert.equal(signedOut, true);
});
