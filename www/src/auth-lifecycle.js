// Keep local sign-out responsive when remote push-token cleanup is offline or stuck.
export async function signOutWithBestEffortCleanup({ cleanup, signOut, onCleanupError = () => {}, timeoutMs = 1500 }) {
  if (typeof signOut !== 'function') throw new TypeError('A sign-out operation is required.');
  let cleanupTimer;
  try {
    if (typeof cleanup === 'function') {
      const cleanupResult = Promise.resolve().then(cleanup);
      const timeout = new Promise(resolve => {
        cleanupTimer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
      });
      const result = await Promise.race([
        cleanupResult.then(() => ({ timedOut: false }), error => ({ timedOut: false, error })),
        timeout
      ]);
      if (result.error) { try { onCleanupError(result.error); } catch {} }
      if (result.timedOut) { try { onCleanupError(new Error('Push-device cleanup timed out; it can be retried later.')); } catch {} }
    }
  } finally {
    if (cleanupTimer) clearTimeout(cleanupTimer);
  }
  return signOut();
}
