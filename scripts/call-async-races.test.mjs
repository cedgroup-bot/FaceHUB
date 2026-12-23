import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../www/src/calls.js', import.meta.url), 'utf8');

test('camera switch is bound to the call and stream that initiated it', () => {
  const start = source.indexOf('async function switchCallCamera()');
  const end = source.indexOf('\nasync function createPeerConnection()', start);
  const fn = source.slice(start, end);
  assert.match(fn, /const callAtStart = active/);
  assert.match(fn, /const callIdAtStart = active\.id/);
  assert.match(fn, /const peerAtStart = active\.pc/);
  assert.match(fn, /const streamAtStart = localStream/);
  assert.match(fn, /active !== callAtStart \|\| active\?\.id !== callIdAtStart \|\| active\?\.pc !== peerAtStart \|\| localStream !== streamAtStart/);
  assert.match(fn, /await sender\.replaceTrack\(currentTrack\)/);
});

test('caller setup failures after session creation run full call teardown', () => {
  const start = source.indexOf('export async function startCall');
  const end = source.indexOf('\nexport async function answerCall', start);
  const fn = source.slice(start, end);
  assert.ok(fn.indexOf('try {') < fn.indexOf('active.peerName = await resolveUserDisplayName'));
  assert.match(fn, /catch \(error\) \{\s*await finishCall\('failed'\)/);
});

test('callee setup failures after accepting a session run full call teardown', () => {
  const start = source.indexOf('export async function answerCall');
  const end = source.indexOf('\nexport async function finishCall', start);
  const fn = source.slice(start, end);
  assert.ok(fn.indexOf('try {') < fn.indexOf('active.peerName = await resolveUserDisplayName'));
  assert.match(fn, /catch \(error\) \{\s*await finishCall\('failed'\)/);
});
