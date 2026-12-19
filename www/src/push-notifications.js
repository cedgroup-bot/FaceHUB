import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { supabase } from './backend.js';

let listenersReady = false;
let activeUserId = null;
let currentToken = null;

async function installListeners() {
  if (listenersReady) return;
  listenersReady = true;
  await PushNotifications.addListener('registration', async token => {
    currentToken = token.value;
    if (!activeUserId || !currentToken) return;
    const { error } = await supabase.rpc('register_push_device', {
      p_token: currentToken,
      p_platform: Capacitor.getPlatform()
    });
    if (error) console.warn('[FaceHUB] Push token registration failed:', error.message);
  });
  await PushNotifications.addListener('registrationError', error => {
    console.warn('[FaceHUB] Native push registration failed:', error);
  });
  await PushNotifications.addListener('pushNotificationReceived', notification => {
    window.dispatchEvent(new CustomEvent('facehub:push-received', { detail: notification }));
  });
  await PushNotifications.addListener('pushNotificationActionPerformed', action => {
    window.dispatchEvent(new CustomEvent('facehub:push-opened', { detail: action.notification }));
  });
}

export async function syncPushRegistration(userId, previousUserId = null) {
  if (!Capacitor.isNativePlatform()) return false;
  activeUserId = userId || null;
  if (!activeUserId) return false;
  if (currentToken) {
    const { error } = await supabase.rpc('register_push_device', {
      p_token: currentToken,
      p_platform: Capacitor.getPlatform()
    });
    if (error) console.warn('[FaceHUB] Push token reassignment failed:', error.message);
  }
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
  await PushNotifications.register();
  return true;
}

export async function unregisterCurrentPushDevice() {
  if (!Capacitor.isNativePlatform() || !currentToken) return;
  const { error } = await supabase.rpc('unregister_push_device', { p_token: currentToken });
  if (error) throw error;
  activeUserId = null;
}
