import test from 'node:test';
import assert from 'node:assert/strict';
import { createResilientRealtimeChannel } from '../www/src/messenger-realtime.js';

function harness() {
  const channels = [];
  const removed = [];
  const timers = [];
  const supabase = {
    channel(name) {
      const channel = {
        name, handlers: [], callback: null,
        on(type, filter, handler) { this.handlers.push({ type, filter, handler }); return this; },
        subscribe(callback) { this.callback = callback; return this; }
      };
      channels.push(channel);
      return channel;
    },
    async removeChannel(channel) { removed.push(channel); return 'ok'; }
  };
  const setTimer = (fn, delay) => {
    const timer = { fn, delay, cleared: false };
    timers.push(timer);
    return timer;
  };
  const clearTimer = timer => { if (timer) timer.cleared = true; };
  return { supabase, channels, removed, timers, setTimer, clearTimer };
}

async function fire(timer) {
  assert.ok(timer && !timer.cleared, 'expected an active timer');
  timer.cleared = true;
  await timer.fn();
}

test('recreates failed Messenger channels with increasing bounded backoff', async () => {
  const h = harness();
  const errors = [];
  const stop = createResilientRealtimeChannel({
    supabase: h.supabase, channelName: 'messenger:test',
    configure: channel => channel.on('postgres_changes', { event: 'INSERT' }, () => {}),
    onStatusError: status => errors.push(status),
    setTimer: h.setTimer, clearTimer: h.clearTimer, logger: { warn() {} }
  });
  assert.equal(h.channels.length, 1);
  h.channels[0].callback('CHANNEL_ERROR');
  assert.equal(h.timers.at(-1).delay, 1000);
  await fire(h.timers.at(-1));
  assert.equal(h.removed.length, 1);
  assert.equal(h.channels.length, 2);
  h.channels[1].callback('TIMED_OUT');
  assert.equal(h.timers.at(-1).delay, 2000);
  await fire(h.timers.at(-1));
  assert.equal(h.channels.length, 3);
  h.channels[2].callback('CLOSED');
  assert.equal(h.timers.at(-1).delay, 4000);
  stop();
  assert.deepEqual(errors, ['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED']);
  assert.ok(h.timers.every(timer => timer.cleared), 'teardown clears pending timers');
});

test('resets backoff only after a stable subscription and ignores stale callbacks', async () => {
  const h = harness();
  let subscribed = 0;
  const stop = createResilientRealtimeChannel({
    supabase: h.supabase, channelName: 'messenger:stable',
    configure: () => {}, onSubscribed: () => subscribed++,
    setTimer: h.setTimer, clearTimer: h.clearTimer, logger: { warn() {} }
  });
  h.channels[0].callback('CHANNEL_ERROR');
  await fire(h.timers.find(timer => timer.delay === 1000));
  const second = h.channels[1];
  second.callback('SUBSCRIBED');
  assert.equal(subscribed, 1);
  const stable = h.timers.find(timer => timer.delay === 30000);
  await fire(stable);
  second.callback('CHANNEL_ERROR');
  assert.equal(h.timers.at(-1).delay, 1000);
  const stale = h.channels[0];
  stale.callback('CLOSED');
  assert.equal(h.timers.filter(timer => !timer.cleared).length, 1);
  stop();
  const count = h.channels.length;
  second.callback('SUBSCRIBED');
  assert.equal(h.channels.length, count);
});


test('coalesces repeated terminal statuses into one retry and removes failed channel once', async () => {
  const h = harness();
  const stop = createResilientRealtimeChannel({
    supabase: h.supabase, channelName: 'messenger:coalesce',
    configure: () => {}, setTimer: h.setTimer, clearTimer: h.clearTimer,
    logger: { warn() {} }
  });
  const failed = h.channels[0];
  failed.callback('CHANNEL_ERROR');
  const retry = h.timers.at(-1);
  failed.callback('TIMED_OUT');
  failed.callback('CLOSED');
  assert.equal(h.timers.filter(timer => !timer.cleared).length, 1);
  await fire(retry);
  assert.deepEqual(h.removed, [failed]);
  assert.equal(h.channels.length, 2);
  stop();
});

test('retries configuration failures and teardown blocks a later reconnect', async () => {
  const h = harness();
  let configureCalls = 0;
  const stop = createResilientRealtimeChannel({
    supabase: h.supabase, channelName: 'messenger:configure-error',
    configure: () => {
      configureCalls++;
      if (configureCalls === 1) throw new Error('configuration failed');
    },
    setTimer: h.setTimer, clearTimer: h.clearTimer, logger: { warn() {} }
  });
  assert.equal(h.channels.length, 1);
  const firstRetry = h.timers.at(-1);
  assert.equal(firstRetry.delay, 1000);
  await fire(firstRetry);
  assert.equal(configureCalls, 2);
  assert.equal(h.channels.length, 2);
  assert.deepEqual(h.removed, [h.channels[0]]);

  h.channels[1].callback('CHANNEL_ERROR');
  const retryAfterDisconnect = h.timers.at(-1);
  assert.equal(retryAfterDisconnect.delay, 2000);
  stop();
  assert.equal(retryAfterDisconnect.cleared, true);

  // Simulate a timer callback already queued when clearTimer ran.
  await retryAfterDisconnect.fn();
  assert.equal(configureCalls, 2);
  assert.equal(h.channels.length, 2);
});


test('preserves private channel options and awaits presence restoration after reconnect', async () => {
  const h = harness();
  const channelOptions = { config: { private: true, presence: { key: 'member-a' } } };
  const receivedOptions = [];
  const originalChannel = h.supabase.channel.bind(h.supabase);
  h.supabase.channel = (name, options) => {
    receivedOptions.push(options);
    return originalChannel(name);
  };
  const observedChannels = [];
  const trackedChannels = [];
  const stop = createResilientRealtimeChannel({
    supabase: h.supabase, channelName: 'facehub:messenger:presence', channelOptions,
    configure: channel => channel.on('presence', { event: 'sync' }, () => {}),
    onChannel: channel => observedChannels.push(channel),
    onSubscribed: async () => { trackedChannels.push(observedChannels.at(-1)); },
    setTimer: h.setTimer, clearTimer: h.clearTimer, logger: { warn() {} }
  });

  h.channels[0].callback('SUBSCRIBED');
  await Promise.resolve();
  assert.deepEqual(trackedChannels, [h.channels[0]]);
  h.channels[0].callback('CHANNEL_ERROR');
  await fire(h.timers.find(timer => timer.delay === 1000));
  assert.equal(h.channels.length, 2);
  assert.equal(observedChannels[1], h.channels[1]);
  assert.deepEqual(receivedOptions, [channelOptions, channelOptions]);

  h.channels[1].callback('SUBSCRIBED');
  await Promise.resolve();
  assert.deepEqual(trackedChannels, [h.channels[0], h.channels[1]]);
  stop();
});


test('reconnects when post-subscription state restoration rejects', async () => {
  const h = harness();
  let restoreCalls = 0;
  const stop = createResilientRealtimeChannel({
    supabase: h.supabase, channelName: 'messenger:restore-failure',
    configure: () => {},
    onSubscribed: async () => {
      restoreCalls++;
      if (restoreCalls === 1) throw new Error('presence track failed');
    },
    setTimer: h.setTimer, clearTimer: h.clearTimer, logger: { warn() {} }
  });

  const first = h.channels[0];
  first.callback('SUBSCRIBED');
  await Promise.resolve();
  await Promise.resolve();
  const retry = h.timers.find(timer => timer.delay === 1000 && !timer.cleared);
  assert.ok(retry, 'failed restoration schedules reconnect');
  await fire(retry);
  assert.equal(h.channels.length, 2);
  assert.deepEqual(h.removed, [first]);

  h.channels[1].callback('SUBSCRIBED');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(restoreCalls, 2);
  assert.equal(h.timers.filter(timer => !timer.cleared).length, 1);
  stop();
});


test('reconnects when synchronous post-subscription state restoration throws', async () => {
  const h = harness();
  let attempts = 0;
  const stop = createResilientRealtimeChannel({
    supabase: h.supabase, channelName: 'messenger:sync-restore',
    configure: () => {},
    onSubscribed: () => {
      attempts++;
      if (attempts === 1) throw new Error('synchronous restore failure');
    },
    setTimer: h.setTimer, clearTimer: h.clearTimer, logger: { warn() {} }
  });
  h.channels[0].callback('SUBSCRIBED');
  assert.equal(h.timers.at(-1).delay, 1000);
  await fire(h.timers.at(-1));
  assert.equal(h.channels.length, 2);
  h.channels[1].callback('SUBSCRIBED');
  assert.equal(attempts, 2);
  stop();
});
