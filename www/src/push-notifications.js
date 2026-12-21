import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { supabase } from './backend.js';

const listenerHandles = new Map();
let activeUserId = null;
let currentToken = null;
let registrationInFlight = null;
let listenerInstallInFlight = null;
let tokenRegistrationQueue = Promise.resolve();

function queueTokenRegistration() {
  const token = currentToken;
  const userId = activeUserId;
  if (!token || !userId) return Promise.resolve();

  const operation = tokenRegistrationQueue.catch(() => {}).then(async () => {
    // Drop stale queued work when an account changes or the native token rotates.
    if (token !== currentToken || userId !== activeUserId) return;
    const { error } = await supabase.rpc('register_push_device', {
      p_token: token,
      p_platform: Capacitor.getPlatform()
    });
    if (error) throw error;
  });
  tokenRegistrationQueue = operation.catch(error => {
    console.warn('[FaceHUB] Push token registration failed:', error.message || error);
  });
  return operation;
}

async function installListeners() {
  if (listenerInstallInFlight) return listenerInstallInFlight;
  listenerInstallInFlight = (async () => {
    const listeners = [
      // Register the tap handler first: Capacitor may replay a cold-start
      // notification action as soon as this listener is attached.
      ['pushNotificationActionPerformed', action => {
        window.dispatchEvent(new CustomEvent('facehub:push-opened', { detail: action.notification }));
      }],
      ['registration', async token => {
        currentToken = token.value;
        try { await queueTokenRegistration(); }
        catch (error) {
          console.warn('[FaceHUB] Push token registration failed:', error.message || error);
        }
      }],
      ['registrationError', error => {
        console.warn('[FaceHUB] Native push registration failed:', error);
      }],
      ['pushNotificationReceived', notification => {
        window.dispatchEvent(new CustomEvent('facehub:push-received', { detail: notification }));
      }]
    ];

    // Track listeners independently so partial setup can be retried safely.
    for (const [eventName, callback] of listeners) {
      if (listenerHandles.has(eventName)) continue;
      const handle = await PushNotifications.addListener(eventName, callback);
      listenerHandles.set(eventName, handle);
    }
  })();

  try {
    await listenerInstallInFlight;
  } finally {
    listenerInstallInFlight = null;
  }
}

// Install action listeners before authentication/session restoration. A user
// tapping an update notification must not have to wait for Supabase to confirm
// the account before the native action event has a JavaScript listener.
export async function initializePushListeners() {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return false;
  await installListeners();
  return true;
}

export async function syncPushRegistration(userId) {
  if (!Capacitor.isNativePlatform()) return false;
  // This sender currently uses the FCM HTTP v1 API. The stock Capacitor iOS
  // plugin reports an APNs token unless Firebase Messaging is wired natively.
  // Keep this implementation Android-only until the iOS FCM token bridge exists.
  if (Capacitor.getPlatform() !== 'android') return false;
  const nextUserId = userId || null;

  if (!nextUserId) {
    await unregisterCurrentPushDevice();
    activeUserId = null;
    return false;
  }

  activeUserId = nextUserId;
  await installListeners();

  // Reassign an already-known native token immediately on account switch.
  // Do this before permission checks: permission denial must not leave the
  // previous account as the owner of this device token.
  if (currentToken) await queueTokenRegistration();

  if (Capacitor.getPlatform() === 'android') {
    await PushNotifications.createChannel({
      id: 'facehub_notifications',
      name: 'FaceHUB Notifications',
      description: 'Messages, calls, friend requests, comments and reactions',
      importance: 5,
      vibration: true
    });
    await PushNotifications.createChannel({
      id: 'facehub_calls',
      name: 'FaceHUB Calls',
      description: 'Incoming voice and video calls',
      importance: 5,
      vibration: true,
      visibility: 1
    });
  }

  let permission = await PushNotifications.checkPermissions();
  if (permission.receive !== 'granted') permission = await PushNotifications.requestPermissions();
  if (permission.receive !== 'granted') return false;

  if (!registrationInFlight) {
    registrationInFlight = PushNotifications.register().finally(() => {
      registrationInFlight = null;
    });
  }
  await registrationInFlight;
  return true;
}

export async function unregisterCurrentPushDevice() {
  if (!Capacitor.isNativePlatform()) return;
  activeUserId = null;

  // Wait for any in-flight/queued registration to settle before revoking.
  await tokenRegistrationQueue.catch(() => {});
  const tokenToRemove = currentToken;
  if (!tokenToRemove) return;

  const { error } = await supabase.rpc('unregister_push_device', { p_token: tokenToRemove });
  if (error) throw error;
  if (currentToken === tokenToRemove) currentToken = null;
}
