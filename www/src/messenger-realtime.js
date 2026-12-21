// Reconnect terminal Supabase Realtime failures without changing the authenticated
// query path used to load authoritative Messenger data.
export function createResilientRealtimeChannel({
  supabase, channelName, channelOptions, configure, onSubscribed = () => {}, onStatusError = () => {}, onChannel = () => {},
  setTimer = setTimeout, clearTimer = clearTimeout, logger = console
}) {
  let active = true;
  let channel = null;
  let retryTimer = null;
  let stableTimer = null;
  let retryAttempt = 0;

  const clearStableTimer = () => {
    if (stableTimer !== null) clearTimer(stableTimer);
    stableTimer = null;
  };

  const scheduleRetry = (failedChannel, status) => {
    if (!active || channel !== failedChannel || retryTimer !== null) return;
    clearStableTimer();
    try { onStatusError(status); } catch (error) {
      logger.warn('[FaceHUB] Messenger Realtime status handler failed:', error);
    }
    const delay = Math.min(30000, 1000 * (2 ** retryAttempt));
    retryAttempt = Math.min(retryAttempt + 1, 5);
    retryTimer = setTimer(async () => {
      retryTimer = null;
      if (!active || channel !== failedChannel) return;
      channel = null;
      try {
        await supabase.removeChannel(failedChannel);
      } catch (error) {
        logger.warn('[FaceHUB] Could not remove failed Messenger channel:', error?.message || error);
      }
      if (active) connect();
    }, delay);
  };

  const connect = () => {
    if (!active) return;
    let nextChannel;
    try {
      nextChannel = supabase.channel(channelName, channelOptions);
      channel = nextChannel;
      try { onChannel(nextChannel); } catch (error) {
        logger.warn('[FaceHUB] Messenger Realtime channel observer failed:', error);
      }
      configure(nextChannel);
      nextChannel.subscribe(status => {
        if (!active || channel !== nextChannel) return;
        if (status === 'SUBSCRIBED') {
          clearStableTimer();
          stableTimer = setTimer(() => {
            stableTimer = null;
            if (active && channel === nextChannel) retryAttempt = 0;
          }, 30000);
          try {
            Promise.resolve(onSubscribed()).catch(error => {
              logger.warn('[FaceHUB] Messenger Realtime subscribe handler failed:', error);
              // A channel that subscribed but failed to restore its account state
              // is not healthy. Recreate it so presence can be tracked again.
              if (active && channel === nextChannel) scheduleRetry(nextChannel, 'CHANNEL_ERROR');
            });
          } catch (error) {
            logger.warn('[FaceHUB] Messenger Realtime subscribe handler failed:', error);
            // Treat synchronous restoration failures the same as rejected promises.
            if (active && channel === nextChannel) scheduleRetry(nextChannel, 'CHANNEL_ERROR');
          }
          return;
        }
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          scheduleRetry(nextChannel, status);
        }
      });
    } catch (error) {
      if (nextChannel) scheduleRetry(nextChannel, 'CHANNEL_ERROR');
      else {
        logger.warn('[FaceHUB] Could not create Messenger Realtime channel:', error?.message || error);
        retryTimer = setTimer(() => {
          retryTimer = null;
          if (active) connect();
        }, Math.min(30000, 1000 * (2 ** retryAttempt)));
        retryAttempt = Math.min(retryAttempt + 1, 5);
      }
    }
  };

  connect();
  return () => {
    if (!active) return;
    active = false;
    if (retryTimer !== null) clearTimer(retryTimer);
    retryTimer = null;
    clearStableTimer();
    const current = channel;
    channel = null;
    if (current) {
      Promise.resolve(supabase.removeChannel(current)).catch(error => {
        logger.warn('[FaceHUB] Could not close Messenger channel:', error?.message || error);
      });
    }
  };
}
