import { App } from '@capacitor/app';
import { registerPlugin } from '@capacitor/core';

const AdMobBanner = registerPlugin('AdMobBanner');
import { showMessengerBubble, hideMessengerBubble } from './chat-bubbles.js';
import { initializePushListeners, syncPushRegistration, unregisterCurrentPushDevice } from './push-notifications.js';
import { watchIncomingCalls, stopWatchingIncomingCalls, startCall } from './calls.js';
import { initializeFaceHUBUpdater } from './updater.js';
import { selectProfileReposts } from './profile-reposts.js';
import { getSession, confirmSession, watchAuth, watchFeedPosts, signUp, verifySignupOtp, resendSignupOtp, signIn, signOut, sendPasswordReset, verifyPasswordResetOtp, updatePassword, ensureProfile, getProfile, loadFeed, loadPostById, refreshMediaUrl, loadMemories, createPost, togglePostReaction, addComment, loadComments, followUser, unfollowUser, searchProfiles, loadFriendsHubData, sendFriendRequest, respondFriendRequest, cancelFriendRequest, unfriendUser, blockFriendUser, unblockFriendUser, getFriendHubProfile, getUserFollowCounts, loadFriendProfilePosts, loadFriendProfileReposts, getProfileViewSettings, recordProfileView, updateProfileViewSettings, getProfileViewHistory, clearProfileViewHistory, restoreFriendRequest, loadAffinity, addAffinityPoints, sendAffinityRequest, respondAffinityRequest, removeAffinitySlot, loadStories, loadStoryFriends, createStory, createTextStory, reactToStory, replyToStory, recordStoryView, archiveStory, loadStoryEngagement, loadStoryArchive, deleteStory, loadNotifications, watchNotifications, markNotificationsRead, createConversation, loadConversations, getConversation, getConversationCallTarget, markMessengerConversationRead, loadMessages, watchConversationMessages, loadCallHistory, watchConversationCalls, watchMessengerInbox, sendMessage, deleteMessage, toggleBookmark, deletePost, updateProfile, uploadProfileImage, loadPageDashboard, searchPublicPages, loadFollowedPages, loadPublicPageById, loadPagePostById, createPage, deletePage, createPagePost, createPagePostRepost, deletePagePostRepost, createPostRepost, deletePostRepost, addPageAdmin, removePageAdmin, uploadPageBranding, updatePageSettings, setPagePostPinned, updatePagePost, deletePagePost, loadPagePostEngagement, setPagePostReaction, addPagePostComment, updatePagePostComment, deletePagePostComment, retryPageMediaCleanup, followPage, unfollowPage, loadChannelDashboard, listPublicChannels, joinPublicChannel, leaveChannel, createChannel, deleteChannel, updateChannelSettings, sendChannelBroadcast, createChannelPoll, voteChannelPoll, setChannelMessagePinned, deleteChannelMessage, updateChannelMessage, startMessengerPresence, stopMessengerPresence, supabase } from './backend.js';

const runtime = { ready: false, session: null, error: null };

// AppState and document visibility can emit the same transition back-to-back.
// Serialize presence writes and collapse intermediate targets so lifecycle
// events cannot create duplicate realtime work or race online/offline updates.
let desiredMessengerPresence = Symbol('unset');
let appliedMessengerPresence = Symbol('unset');
let messengerPresenceSync = null;
let messengerPresenceRetryTimer = null;
let messengerPresenceRetryAttempt = 0;
const messengerPresenceRetryDelays = [1000, 2000, 4000, 8000, 16000, 30000];

function scheduleMessengerPresenceRetry(userId) {
  if (!userId || userId !== runtime.session?.user?.id || document.visibilityState !== 'visible' || !navigator.onLine) return;
  if (messengerPresenceRetryTimer) clearTimeout(messengerPresenceRetryTimer);
  const delay = messengerPresenceRetryDelays[Math.min(messengerPresenceRetryAttempt, messengerPresenceRetryDelays.length - 1)];
  messengerPresenceRetryAttempt++;
  messengerPresenceRetryTimer = setTimeout(() => {
    messengerPresenceRetryTimer = null;
    if (userId !== runtime.session?.user?.id || document.visibilityState !== 'visible' || !navigator.onLine) return;
    // Invalidate the optimistic "applied" marker: the backend has released
    // the failed channel, so the next lifecycle sync must create a new one.
    appliedMessengerPresence = Symbol('presence-retry');
    syncMessengerPresence(userId, true);
  }, delay);
}

function cancelMessengerPresenceRetry(reset = false) {
  if (messengerPresenceRetryTimer) clearTimeout(messengerPresenceRetryTimer);
  messengerPresenceRetryTimer = null;
  if (reset) messengerPresenceRetryAttempt = 0;
}

function syncMessengerPresence(userId, shouldBeActive = document.visibilityState === 'visible') {
  desiredMessengerPresence = userId && shouldBeActive && navigator.onLine ? userId : null;
  if (!desiredMessengerPresence) cancelMessengerPresenceRetry(true);
  if (messengerPresenceSync) return messengerPresenceSync;
  if (desiredMessengerPresence === appliedMessengerPresence) return Promise.resolve();
  messengerPresenceSync = (async () => {
    while (desiredMessengerPresence !== appliedMessengerPresence) {
      const targetUserId = desiredMessengerPresence;
      if (targetUserId) await startMessengerPresence(targetUserId);
      else await stopMessengerPresence();
      appliedMessengerPresence = targetUserId;
    }
  })().catch(error => {
    console.warn('[FaceHUB] Messenger presence sync deferred:', error?.message || error);
  }).finally(() => {
    messengerPresenceSync = null;
  });
  return messengerPresenceSync;
}
window.addEventListener('facehub:messenger-presence-failed', event => {
  const failedUserId = event.detail?.userId;
  if (failedUserId && failedUserId === runtime.session?.user?.id) {
    scheduleMessengerPresenceRetry(failedUserId);
  }
});
window.addEventListener('facehub:messenger-presence-subscribed', event => {
  if (event.detail?.userId === runtime.session?.user?.id) cancelMessengerPresenceRetry(true);
});

window.FaceHUB = window.FaceHUB || {};
window.FaceHUB.runtime = runtime;
window.FaceHUB.api = { signUp, verifySignupOtp, resendSignupOtp, signIn, signOut: faceHubSignOut, confirmSession, watchFeedPosts, retryAuth: retryAuthBootstrap, sendPasswordReset, verifyPasswordResetOtp, updatePassword, ensureProfile, getProfile, getUserFollowCounts, loadFeed, loadPostById, refreshMediaUrl, loadMemories, createPost, togglePostReaction, addComment, loadComments, followUser, unfollowUser, searchProfiles, loadFriendsHubData, sendFriendRequest, respondFriendRequest, cancelFriendRequest, unfriendUser, blockFriendUser, unblockFriendUser, getFriendHubProfile, loadFriendProfilePosts, loadFriendProfileReposts, selectProfileReposts, getProfileViewSettings, recordProfileView, updateProfileViewSettings, getProfileViewHistory, clearProfileViewHistory, restoreFriendRequest, loadAffinity, addAffinityPoints, sendAffinityRequest, respondAffinityRequest, removeAffinitySlot, loadStories, loadStoryFriends, createStory, createTextStory, reactToStory, replyToStory, recordStoryView, archiveStory, loadStoryEngagement, loadStoryArchive, deleteStory, loadNotifications, watchNotifications, markNotificationsRead, createConversation, loadConversations, getConversation, getConversationCallTarget, markMessengerConversationRead, loadMessages, watchConversationMessages, loadCallHistory, watchConversationCalls, watchMessengerInbox, sendMessage, deleteMessage, toggleBookmark, deletePost, updateProfile, uploadProfileImage, loadPageDashboard, searchPublicPages, deletePage, deleteChannel, loadFollowedPages, loadPublicPageById, loadPagePostById, createPage, createPagePost, createPagePostRepost, deletePagePostRepost, createPostRepost, deletePostRepost, addPageAdmin, removePageAdmin, uploadPageBranding, updatePageSettings, setPagePostPinned, updatePagePost, deletePagePost, loadPagePostEngagement, setPagePostReaction, addPagePostComment, updatePagePostComment, deletePagePostComment, retryPageMediaCleanup, followPage, unfollowPage, loadChannelDashboard, listPublicChannels, joinPublicChannel, leaveChannel, createChannel, updateChannelSettings, sendChannelBroadcast, createChannelPoll, voteChannelPoll, setChannelMessagePinned, deleteChannelMessage, updateChannelMessage, startMessengerPresence, stopMessengerPresence, supabase };
window.FaceHUB.api.showMessengerBubble = showMessengerBubble;
window.FaceHUB.api.hideMessengerBubble = hideMessengerBubble;
window.FaceHUB.api.positionNativeFeedAd = options => AdMobBanner.positionNativeFeedAd(options);
window.FaceHUB.api.hideNativeFeedAd = () => AdMobBanner.hideNativeFeedAd();
window.FaceHUB.updater = initializeFaceHUBUpdater();

// Attach the WebView action handler before registering the native listener.
// This closes the cold-start race where Capacitor replays a tap immediately.
window.addEventListener('facehub:push-opened', event => {
  const notification = event.detail || {};
  const data = notification.data || {};
  if (data.kind !== 'app_update') return;
  window.FaceHUB.updater?.checkForUpdates({ force: true }).catch(error => {
    console.warn('[FaceHUB] Could not open the available update:', error.message || error);
  });
});

// Register native notification-action listeners immediately, before Supabase
// session restoration can delay delivery of a cold-start notification tap.
initializePushListeners().catch(error => {
  console.warn('[FaceHUB] Early push listener setup failed:', error.message || error);
});

window.addEventListener('facehub:push-received', event => {
  const notification = event.detail || {};
  const data = notification.data || {};
  if (data.kind !== 'message' || data.entity_type !== 'conversation' || !data.entity_id) return;
  showMessengerBubble({
    conversationId: data.entity_id,
    title: notification.title || data.title || 'FaceHUB',
    body: notification.body || data.body || 'New message'
  }).catch(error => console.warn('[FaceHUB] Could not show Messenger bubble:', error.message || error));
});

async function faceHubSignOut() {
  // Fail closed: do not sign out while this device is still registered to the
  // current account, otherwise private notifications may continue arriving.
  await unregisterCurrentPushDevice();
  return signOut();
}

function dispatchFaceHubUrl(url) {
  if (!url) return;
  window.dispatchEvent(new CustomEvent('facehub:open-url', { detail: { url } }));
}
App.addListener('appUrlOpen', event => dispatchFaceHubUrl(event.url));
App.addListener('appStateChange', ({ isActive }) => {
  const userId = runtime.session?.user?.id;
  syncMessengerPresence(userId, isActive);
  if (isActive && runtime.session?.user) {
    // Re-sync the device token when the app returns. This repairs transient
    // registration/network failures without waiting for a fresh login.
    syncPushRegistration(runtime.session.user.id).catch(error => {
      console.warn('[FaceHUB] Push registration retry deferred:', error.message || error);
    });
    retryPageMediaCleanup().catch(error => {
      console.warn('[FaceHUB] Page media cleanup retry deferred:', error.message);
    });
  }
});

document.addEventListener('visibilitychange', () => {
  const userId = runtime.session?.user?.id;
  if (!userId) return;
  syncMessengerPresence(userId);
});

window.addEventListener('offline', () => {
  // Clear stale online indicators immediately when this device disconnects.
  syncMessengerPresence(runtime.session?.user?.id, false);
});

window.addEventListener('online', () => {
  const userId = runtime.session?.user?.id;
  if (!userId) return;
  // Recover push registration and online presence after Wi-Fi/mobile-data
  // returns, even if the user never backgrounds or relaunches the app.
  syncPushRegistration(userId).catch(error => {
    console.warn('[FaceHUB] Push registration retry after network recovery failed:', error.message || error);
  });
  syncMessengerPresence(userId);
});
App.getLaunchUrl().then(result => dispatchFaceHubUrl(result?.url)).catch(error => {
  console.warn('[FaceHUB] Could not read launch URL:', error);
});

let lastAppliedSessionId;
let hasAppliedInitialSession = false;
let authEventGeneration = 0;

async function applySession(session, eventGeneration, { skipConfirmation = false } = {}) {
  const requestedUserId = session?.user?.id || null;
  if (requestedUserId && !skipConfirmation) {
    // Confirm against Supabase's persisted session. The SDK owns token refresh;
    // a separate getUser request here would make offline resume look like logout.
    session = await confirmSession(requestedUserId);
    if (eventGeneration !== authEventGeneration) return;
  }
  if (eventGeneration !== authEventGeneration) return;
  const userId = session?.user?.id || null;
  if (hasAppliedInitialSession && userId === lastAppliedSessionId) return;
  hasAppliedInitialSession = true;
  lastAppliedSessionId = userId;
  runtime.session = session || null;
  if (userId) {
    AdMobBanner.showBanner().catch(error => console.warn('[FaceHUB] AdMob banner unavailable:', error.message || error));
  } else {
    AdMobBanner.hideBanner().catch(error => console.warn('[FaceHUB] AdMob banner cleanup failed:', error.message || error));
  }
  // Start Presence on cold launch as soon as the persisted auth session is applied.
  syncMessengerPresence(userId);
  syncPushRegistration(userId).catch(error => {
    console.warn('[FaceHUB] Push registration is not ready:', error.message || error);
  });
  if (session?.user) watchIncomingCalls(); else stopWatchingIncomingCalls();

  if (typeof window.faceHubHandleSession === 'function') {
    await window.faceHubHandleSession(session || null);
  }
  if (session?.user) {
    retryPageMediaCleanup().catch(error => {
      console.warn('[FaceHUB] Page media cleanup retry deferred:', error.message);
    });
  }
}


async function retryAuthBootstrap() {
  const generation = ++authEventGeneration;
  runtime.error = null;
  try {
    // One SDK-owned session read is enough here. Avoid a second confirmation
    // request during recovery, especially when connectivity is intermittent.
    const session = await getSession();
    if (generation !== authEventGeneration) return false;
    runtime.ready = true;
    await applySession(session, generation, { skipConfirmation: true });
    if (generation !== authEventGeneration) return false;
    runtime.error = null;
    window.dispatchEvent(new CustomEvent('facehub:backend-ready', { detail: runtime }));
    return true;
  } catch (error) {
    if (generation !== authEventGeneration) return false;
    runtime.ready = true;
    runtime.error = error;
    // A failed refresh must not erase an identity already restored from the
    // persisted INITIAL_SESSION event. Keep the shell and allow a later retry.
    if (runtime.session?.user && typeof window.faceHubHandleSession === 'function') {
      await window.faceHubHandleSession(runtime.session);
    }
    window.dispatchEvent(new CustomEvent('facehub:backend-error', { detail: { message: error.message } }));
    throw error;
  }
}

function queueAuthEvent(event, session) {
  const eventGeneration = ++authEventGeneration;
  // Avoid calling Supabase auth methods while its auth-state callback is active.
  setTimeout(() => {
    applySession(session, eventGeneration).catch(async error => {
      if (eventGeneration !== authEventGeneration) return;
      console.error('[FaceHUB] Could not confirm the active account:', error);

      // Auth events are emitted by Supabase from its persisted session state.
      // Keep that identity if a transient refresh/network error prevents a
      // follow-up read. Only an explicit SIGNED_OUT event may clear the UI.
      const eventUserId = session?.user?.id || null;
      if (eventUserId) {
        if (runtime.session?.user?.id === eventUserId) return;
        runtime.session = session;
        lastAppliedSessionId = eventUserId;
        hasAppliedInitialSession = true;
        // Keep online presence aligned with the persisted auth identity even
        // when confirmation fails during a transient network interruption.
        syncMessengerPresence(eventUserId);
        // Keep device-token ownership aligned with the auth event even when
        // session confirmation is temporarily unavailable.
        syncPushRegistration(eventUserId).catch(pushError => {
          console.warn('[FaceHUB] Push registration is not ready:', pushError.message || pushError);
        });
        watchIncomingCalls();
        if (typeof window.faceHubHandleSession === 'function') {
          await window.faceHubHandleSession(session);
        }
        return;
      }
      if (event !== 'SIGNED_OUT' && runtime.session?.user) return;

      runtime.session = null;
      // A failed confirmation must not leave the previous account appearing
      // online after an explicit sign-out event.
      syncMessengerPresence(null);
      AdMobBanner.hideBanner().catch(error => console.warn('[FaceHUB] AdMob banner cleanup failed:', error.message || error));
      lastAppliedSessionId = null;
      hasAppliedInitialSession = true;
      stopWatchingIncomingCalls();
      if (typeof window.faceHubHandleSession === 'function') {
        await window.faceHubHandleSession(null);
      }
    });
  }, 0);
}

try {
  // Subscribe first so an auth transition cannot slip between getSession and
  // listener registration. The generation check prevents stale initial state.
  watchAuth((event, session) => {
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED' || event === 'INITIAL_SESSION' || event === 'PASSWORD_RECOVERY') {
      queueAuthEvent(event, session);
    }
    if (event === 'PASSWORD_RECOVERY') {
      window.dispatchEvent(new CustomEvent('facehub:password-recovery'));
    }
  });
  const initialGeneration = authEventGeneration;
  const initialSession = await getSession();
  runtime.ready = true;
  if (initialGeneration === authEventGeneration) {
    await applySession(initialSession, initialGeneration);
  }
  // Signal the splash controller only after the persisted auth state has been
  // applied to the UI, preventing a blank WebView frame between splash and login/feed.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    window.dispatchEvent(new CustomEvent('facehub:app-first-render', { detail: runtime }));
  }));
  window.dispatchEvent(new CustomEvent('facehub:backend-ready', { detail: runtime }));
} catch (error) {
  runtime.ready = true;
  runtime.error = error;
  console.error('[FaceHUB] Supabase initialization failed:', error);
  // If Supabase emitted a persisted session before a transient refresh/read
  // failure, preserve that account. Otherwise reveal login instead of leaving
  // the login overlay hidden behind an unauthenticated shell.
  try {
    if (typeof window.faceHubHandleSession === 'function') {
      await window.faceHubHandleSession(runtime.session?.user ? runtime.session : null);
    } else {
      window.dispatchEvent(new CustomEvent('facehub:app-first-render', { detail: runtime }));
    }
  } catch (uiError) {
    console.error('[FaceHUB] Could not recover the startup UI:', uiError);
    window.dispatchEvent(new CustomEvent('facehub:app-first-render', { detail: runtime }));
  }
  window.dispatchEvent(new CustomEvent('facehub:backend-error', { detail: { message: error.message } }));
}