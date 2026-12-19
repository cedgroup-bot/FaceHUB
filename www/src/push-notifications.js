import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { supabase } from './backend.js';

const listenerHandles = new Map();
let activeUserId = null;
let currentToken = null;
let registrationInFlight = null;
let listenerInstallInFlight = null;
let tokenRegistrationInFlight = null;

async function installListeners() {
  if (listenerInstallInFlight) return listenerInstallInFlight;
  listenerInstallInFlight = (async () => {
  const listeners = [
    ['registration', async token => {
      currentToken = token.value;
      if (!activeUserId || !currentToken) return;
      tokenRegistrationInFlight = supabase.rpc('register_push_device', {
        p_token: currentToken,
        p_platform: Capacitor.getPlatform()
      }).then(({ error }) => {
        if (error) console.warn('[FaceHUB] Push token registration failed:', error.message);
      }).finally(() => { tokenRegistrationInFlight = null; });
      await tokenRegistrationInFlight;
    }],
    ['registrationError', error => {
      console.warn('[FaceHUB] Native push registration failed:', error);
    }],
    ['pushNotificationReceived', notification => {
      window.dispatchEvent(new CustomEvent('facehub:push-received', { detail: notification }));
    }],
    ['pushNotificationActionPerformed', action => {
      window.dispatchEvent(new CustomEvent('facehub:push-opened', { detail: action.notification }));
    }]
  ];

  // Track each listener separately. A failed addListener call can then be retried
  // without suppressing the remaining listeners or installing duplicates.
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

export async function syncPushRegistration(userId) {
  if (!Capacitor.isNativePlatform()) return false;
  const nextUserId = userId || null;

  if (!nextUserId) {
    // This is best-effort for auth expiry/external sign-out. The explicit logout
    // path unregisters before Supabase invalidates the authenticated session.
    await unregisterCurrentPushDevice();
    activeUserId = null;
    return false;
  }

  activeUserId = nextUserId;
  await installListeners();

  if (Capacitor.getPlatform() === 'android') {
    await PushNotifications.createChannel({
      id: 'facehub_notifications',
      name: 'FaceHUB Notifications',
      description: 'Messages, calls, friend requests, comments and reactions',
      importance: 5,
      vibration: true
    });
  }

  let permission = await PushNotifications.checkPermissions();
  if (permission.receive !== 'granted') permission = await PushNotifications.requestPermissions();
  if (permission.receive !== 'granted') return false;

  // Serialize native registration requests so rapid account changes cannot
  // register stale state concurrently.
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
  if (!currentToken) return;

  if (tokenRegistrationInFlight) await tokenRegistrationInFlight;
  const tokenToRemove = currentToken;
  if (!tokenToRemove) return;
  const { error } = await supabase.rpc('unregister_push_device', { p_token: tokenToRemove });
  if (error) throw error;
  currentToken = null;
}
