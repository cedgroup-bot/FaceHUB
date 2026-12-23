import test from 'node:test';
import assert from 'node:assert/strict';
import { runCallTerminationOnce } from '../www/src/call-termination.mjs';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('concurrent terminal events share one in-flight operation and one cleanup', async () => {
  const call = { id: 'call-123' };
  const gate = deferred();
  let databaseTransitions = 0;
  let cleanups = 0;
  const operation = async () => {
    databaseTransitions += 1;
    try { await gate.promise; }
    finally { cleanups += 1; }
  };
  const first = runCallTerminationOnce(call, operation);
  const second = runCallTerminationOnce(call, operation);
  const third = runCallTerminationOnce(call, operation);
  assert.strictEqual(first, second);
  assert.strictEqual(second, third);
  await Promise.resolve();
  assert.equal(databaseTransitions, 1);
  gate.resolve();
  await Promise.all([first, second, third]);
  assert.equal(databaseTransitions, 1);
  assert.equal(cleanups, 1);
});

test('a failed terminal transition is shared and never silently retried', async () => {
  const call = { id: 'call-456' };
  const gate = deferred();
  const failure = new Error('database update failed');
  let attempts = 0;
  const operation = async () => { attempts += 1; await gate.promise; throw failure; };
  const first = runCallTerminationOnce(call, operation);
  const second = runCallTerminationOnce(call, operation);
  assert.strictEqual(first, second);
  gate.resolve();
  await assert.rejects(first, error => error === failure);
  await assert.rejects(second, error => error === failure);
  assert.equal(attempts, 1);
});

test('separate call sessions do not share termination state', async () => {
  const firstCall = { id: 'first' };
  const secondCall = { id: 'second' };
  let firstRuns = 0;
  let secondRuns = 0;
  const first = runCallTerminationOnce(firstCall, async () => { firstRuns += 1; });
  const second = runCallTerminationOnce(secondCall, async () => { secondRuns += 1; });
  await Promise.all([first, second]);
  assert.equal(firstRuns, 1);
  assert.equal(secondRuns, 1);
  assert.notStrictEqual(first, second);
});
