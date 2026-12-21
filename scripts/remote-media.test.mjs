import test from 'node:test';
import assert from 'node:assert/strict';
import { addRemoteTracks, watchRemoteVideoUnmute } from '../www/src/remote-media.mjs';

function stream() {
  const tracks = [];
  return { getTracks: () => [...tracks], addTrack: track => tracks.push(track) };
}
const track = (id, kind = 'video') => ({ id, kind, readyState: 'live', muted: false });

test('attaches streamless remote video tracks', () => {
  const remote = stream();
  const incoming = track('remote-video');
  assert.deepEqual(addRemoteTracks(remote, { track: incoming, streams: [] }), [incoming]);
  assert.deepEqual(remote.getTracks(), [incoming]);
});

test('copies associated audio and video tracks without duplicate ids', () => {
  const remote = stream();
  const video = track('video');
  const audio = track('audio', 'audio');
  const associated = { getTracks: () => [video, audio] };
  assert.deepEqual(addRemoteTracks(remote, { track: video, streams: [associated] }), [video, audio]);
  assert.deepEqual(addRemoteTracks(remote, { track: video, streams: [associated] }), []);
  assert.deepEqual(remote.getTracks(), [video, audio]);
});

test('does not attach a duplicate incoming track when stream already contains it', () => {
  const remote = stream();
  const video = track('same-id');
  addRemoteTracks(remote, { track: video, streams: [{ getTracks: () => [video] }] });
  assert.equal(remote.getTracks().length, 1);
});

test('registers unmute as a removable event listener without overwriting onunmute', () => {
  const listeners = new Map();
  const original = () => {};
  const video = { kind: 'video', onunmute: original, addEventListener: (name, fn, options) => listeners.set(name, { fn, options }) };
  const controller = new AbortController();
  const resume = () => {};
  assert.equal(watchRemoteVideoUnmute(video, resume, controller.signal), true);
  assert.equal(video.onunmute, original);
  assert.equal(listeners.get('unmute').fn, resume);
  assert.equal(listeners.get('unmute').options.signal, controller.signal);
  controller.abort();
});

test('ignores non-video tracks for video-unmute playback handling', () => {
  let called = false;
  assert.equal(watchRemoteVideoUnmute(track('audio', 'audio'), () => { called = true; }), false);
  assert.equal(called, false);
});
