import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../www/index.html', import.meta.url), 'utf8');

function loadProductionPlaybackFunctions() {
  const manualState = source.match(/const manuallyPausedVideos = new WeakSet\(\);[\s\S]*?function fhShouldAutoPlayVideo\(player\) \{[\s\S]*?\n    \}/)?.[0];
  const cleanup = source.match(/function pauseVideosWithin\(container\) \{[\s\S]*?\n    \}/)?.[0];
  assert.ok(manualState, 'manual-pause policy must exist in production HTML');
  assert.ok(cleanup, 'shared media cleanup must exist in production HTML');
  const context = { WeakSet, fhActiveVideo: null, videoMuted: false, console };
  vm.createContext(context);
  vm.runInContext(manualState + '\n' + cleanup, context);
  return context;
}

function fakePlayer(tagName = 'VIDEO') {
  return {
    tagName, paused: false, muted: false, src: 'blob:playing',
    removed: false, loaded: false, attributes: { src: 'blob:playing' },
    children: [],
    pause() { this.paused = true; },
    removeAttribute(name) { delete this.attributes[name]; this.removed = true; },
    querySelectorAll(selector) { return selector === 'source' ? this.children : []; },
    load() { this.loaded = true; },
    closest(selector) { return selector === '#video-feed-container' ? {} : null; }
  };
}

test('a trusted native-controls pause blocks later observer autoplay', () => {
  const ctx = loadProductionPlaybackFunctions();
  const player = fakePlayer();
  ctx.fhRecordVideoPauseIntent({ isTrusted: true, target: player });
  ctx.fhMarkManualVideoPause({ isTrusted: true, target: player });
  assert.equal(ctx.fhShouldAutoPlayVideo(player), false);
});

test('a trusted programmatic pause without a user gesture does not become a manual pause', () => {
  const ctx = loadProductionPlaybackFunctions();
  const player = fakePlayer();
  // Browser-generated pause events are trusted even when caused by player.pause().
  ctx.fhMarkManualVideoPause({ isTrusted: true, target: player });
  assert.equal(ctx.fhShouldAutoPlayVideo(player), true);
});

test('a programmatic trusted play without a recent user gesture cannot clear manual pause', () => {
  const ctx = loadProductionPlaybackFunctions();
  const player = fakePlayer();
  ctx.fhRecordVideoPauseIntent({ isTrusted: true, target: player });
  ctx.fhMarkManualVideoPause({ isTrusted: true, target: player });
  ctx.fhClearManualVideoPause({ isTrusted: true, target: player });
  assert.equal(ctx.fhShouldAutoPlayVideo(player), false);
});

test('an explicit trusted play after a recent user gesture clears manual pause', () => {
  const ctx = loadProductionPlaybackFunctions();
  const player = fakePlayer();
  ctx.fhRecordVideoPauseIntent({ isTrusted: true, target: player });
  ctx.fhMarkManualVideoPause({ isTrusted: true, target: player });
  player.paused = true;
  ctx.fhRecordVideoPlayIntent({ isTrusted: true, target: player });
  ctx.fhClearManualVideoPause({ isTrusted: true, target: player });
  assert.equal(ctx.fhShouldAutoPlayVideo(player), true);
});

test('an expired play gesture cannot clear manual pause', () => {
  let now = 1000;
  const ctx = loadProductionPlaybackFunctions();
  ctx.Date = { now: () => now };
  const player = fakePlayer();
  ctx.fhRecordVideoPauseIntent({ isTrusted: true, target: player });
  ctx.fhMarkManualVideoPause({ isTrusted: true, target: player });
  player.paused = true;
  ctx.fhRecordVideoPlayIntent({ isTrusted: true, target: player });
  now = 2500;
  ctx.fhClearManualVideoPause({ isTrusted: true, target: player });
  assert.equal(ctx.fhShouldAutoPlayVideo(player), false);
});

test('manual pause state is isolated per Video Feed player', () => {
  const ctx = loadProductionPlaybackFunctions();
  const paused = fakePlayer();
  const other = fakePlayer();
  ctx.fhRecordVideoPauseIntent({ isTrusted: true, target: paused });
  ctx.fhMarkManualVideoPause({ isTrusted: true, target: paused });
  assert.equal(ctx.fhShouldAutoPlayVideo(paused), false);
  assert.equal(ctx.fhShouldAutoPlayVideo(other), true);
});

test('shared refresh cleanup pauses and releases video and audio sources', () => {
  const ctx = loadProductionPlaybackFunctions();
  const video = fakePlayer('VIDEO');
  const audio = fakePlayer('AUDIO');
  const source = { attributes: { src: 'blob:source' }, removeAttribute(name) { delete this.attributes[name]; } };
  video.children = [source];
  const container = {
    contains(player) { return player === video; },
    querySelectorAll(selector) { return selector === 'video, audio' ? [video, audio] : []; }
  };
  ctx.fhActiveVideo = video;
  ctx.videoMuted = false;
  ctx.pauseVideosWithin(container);
  for (const player of [video, audio]) {
    assert.equal(player.paused, true);
    assert.equal(player.removed, true);
    assert.equal(player.loaded, true);
  }
  assert.equal(video.muted, true);
  assert.equal(source.attributes.src, undefined);
  assert.equal(ctx.fhActiveVideo, null);
  assert.equal(ctx.videoMuted, true);
});

test('an expired user gesture does not turn a later programmatic pause into a manual pause', () => {
  let now = 1000;
  const ctx = loadProductionPlaybackFunctions();
  ctx.Date = { now: () => now };
  const player = fakePlayer();
  ctx.fhRecordVideoPauseIntent({ isTrusted: true, target: player });
  now = 2500;
  ctx.fhMarkManualVideoPause({ isTrusted: true, target: player });
  assert.equal(ctx.fhShouldAutoPlayVideo(player), true);
});

test('manual-pause detection ignores players outside Video Feed', () => {
  const ctx = loadProductionPlaybackFunctions();
  const player = fakePlayer();
  player.closest = () => null;
  ctx.fhRecordVideoPauseIntent({ isTrusted: true, target: player });
  ctx.fhMarkManualVideoPause({ isTrusted: true, target: player });
  assert.equal(ctx.fhShouldAutoPlayVideo(player), true);
});

test('manual-pause detection ignores non-video event targets', () => {
  const ctx = loadProductionPlaybackFunctions();
  const button = fakePlayer('BUTTON');
  ctx.fhRecordVideoPauseIntent({ isTrusted: true, target: button });
  ctx.fhMarkManualVideoPause({ isTrusted: true, target: button });
  assert.equal(ctx.fhShouldAutoPlayVideo(button), true);
});



function loadVideoVisibilityHelpers() {
  const helpers = source.match(/function fhUpdateVideoVisibility\(entries, visibility\) \{[\s\S]*?\n    \}/)?.[0]
    + '\n' + source.match(/function fhGetActiveVisibleVideo\(visibility, tab, saverMode\) \{[\s\S]*?\n    \}/)?.[0];
  assert.ok(helpers.includes('fhUpdateVideoVisibility'));
  assert.ok(helpers.includes('fhGetActiveVisibleVideo'));
  const context = { Map };
  vm.createContext(context);
  vm.runInContext(helpers, context);
  return context;
}

test('video visibility tracking uses observer ratios and removes offscreen players', () => {
  const ctx = loadVideoVisibilityHelpers();
  const first = { id: 'first' };
  const second = { id: 'second' };
  const visibility = new Map();
  ctx.fhUpdateVideoVisibility([
    { target: first, isIntersecting: true, intersectionRatio: 0.72 },
    { target: second, isIntersecting: true, intersectionRatio: 0.31 }
  ], visibility);
  assert.equal(ctx.fhGetActiveVisibleVideo(visibility, 'videos', false), first);
  ctx.fhUpdateVideoVisibility([
    { target: first, isIntersecting: false, intersectionRatio: 0 }
  ], visibility);
  assert.equal(visibility.has(first), false);
  assert.equal(ctx.fhGetActiveVisibleVideo(visibility, 'videos', false), null);
});

test('video visibility tracking respects inactive tab and data saver mode', () => {
  const ctx = loadVideoVisibilityHelpers();
  const player = { id: 'visible' };
  const visibility = new Map([[player, 0.95]]);
  assert.equal(ctx.fhGetActiveVisibleVideo(visibility, 'feed', false), null);
  assert.equal(ctx.fhGetActiveVisibleVideo(visibility, 'videos', true), null);
  assert.equal(ctx.fhGetActiveVisibleVideo(visibility, 'videos', false), player);
});
