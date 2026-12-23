/**
 * Run a call's terminal transition at most once.
 * Store the promise synchronously before invoking asynchronous work so
 * simultaneous UI, peer-state, and signaling events share the same result.
 */
export function runCallTerminationOnce(call, operation) {
  if (call.finishPromise) return call.finishPromise;
  call.finishPromise = Promise.resolve().then(operation);
  return call.finishPromise;
}
