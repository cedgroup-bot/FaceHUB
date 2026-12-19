import { App } from '@capacitor/app';
import { watchIncomingCalls, stopWatchingIncomingCalls, startCall } from './calls.js';
import { getSession, confirmSession, watchAuth, signUp, signIn, signOut, sendPasswordReset, updatePassword, ensureProfile, getProfile, loadFeed, createPost, togglePostReaction, addComment, loadComments, followUser, unfollowUser, searchProfiles, loadFriendsHubData, sendFriendRequest, respondFriendRequest, cancelFriendRequest, unfriendUser, blockFriendUser, unblockFriendUser, getFriendHubProfile, getProfileViewSettings, updateProfileViewSettings, getProfileViewHistory, clearProfileViewHistory, restoreFriendRequest, loadStories, loadStoryFriends, createStory, createTextStory, reactToStory, replyToStory, recordStoryView, archiveStory, loadStoryEngagement, loadStoryArchive, deleteStory, loadNotifications, markNotificationsRead, createConversation, loadConversations, loadMessages, sendMessage, toggleBookmark, deletePost, updateProfile, uploadProfileImage, loadPageDashboard, searchPublicPages, loadFollowedPages, loadPublicPageById, loadPagePostById, createPage, createPagePost, createPagePostRepost, deletePagePostRepost, addPageAdmin, removePageAdmin, uploadPageBranding, updatePageSettings, setPagePostPinned, updatePagePost, deletePagePost, loadPagePostEngagement, setPagePostReaction, addPagePostComment, updatePagePostComment, deletePagePostComment, retryPageMediaCleanup, followPage, unfollowPage, loadChannelDashboard, listPublicChannels, joinPublicChannel, leaveChannel, createChannel, updateChannelSettings, sendChannelBroadcast, createChannelPoll, voteChannelPoll, setChannelMessagePinned, deleteChannelMessage, updateChannelMessage, startMessengerPresence, stopMessengerPresence, supabase } from './backend.js';

const runtime = { ready: false, session: null, error: null };
window.FaceHUB = window.FaceHUB || {};
window.FaceHUB.runtime = runtime;
window.FaceHUB.api = { signUp, signIn, signOut, confirmSession, sendPasswordReset, updatePassword, ensureProfile, getProfile, loadFeed, createPost, togglePostReaction, addComment, loadComments, followUser, unfollowUser, searchProfiles, loadFriendsHubData, sendFriendRequest, respondFriendRequest, cancelFriendRequest, unfriendUser, blockFriendUser, unblockFriendUser, getFriendHubProfile, getProfileViewSettings, updateProfileViewSettings, getProfileViewHistory, clearProfileViewHistory, restoreFriendRequest, loadStories, loadStoryFriends, createStory, createTextStory, reactToStory, replyToStory, recordStoryView, archiveStory, loadStoryEngagement, loadStoryArchive, deleteStory, loadNotifications, markNotificationsRead, createConversation, loadConversations, loadMessages, sendMessage, toggleBookmark, deletePost, updateProfile, uploadProfileImage, loadPageDashboard, loadFollowedPages, loadPublicPageById, loadPagePostById, createPage, createPagePost, createPagePostRepost, deletePagePostRepost, addPageAdmin, removePageAdmin, uploadPageBranding, updatePageSettings, setPagePostPinned, updatePagePost, deletePagePost, loadPagePostEngagement, setPagePostReaction, addPagePostComment, updatePagePostComment, deletePagePostComment, retryPageMediaCleanup, followPage, unfollowPage, loadChannelDashboard, listPublicChannels, joinPublicChannel, leaveChannel, createChannel, updateChannelSettings, sendChannelBroadcast, createChannelPoll, voteChannelPoll, setChannelMessagePinned, deleteChannelMessage, updateChannelMessage, startMessengerPresence, stopMessengerPresence, supabase };


function dispatchFaceHubUrl(url) {
  if (!url) return;
  window.dispatchEvent(new CustomEvent('facehub:open-url', { detail: { url } }));
}
App.addListener('appUrlOpen', event => dispatchFaceHubUrl(event.url));
App.addListener('appStateChange', ({ isActive }) => {
  if (isActive && runtime.session?.user) {
    retryPageMediaCleanup().catch(error => {
      console.warn('[FaceHUB] Page media cleanup retry deferred:', error.message);
    });
  }
});
App.getLaunchUrl().then(result => dispatchFaceHubUrl(result?.url)).catch(error => {
  console.warn('[FaceHUB] Could not read launch URL:', error);
});

let lastAppliedSessionId;
let hasAppliedInitialSession = false;
let authEventGeneration = 0;

async function applySession(session, eventGeneration) {
  const requestedUserId = session?.user?.id || null;
  if (requestedUserId) {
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
        watchIncomingCalls();
        if (typeof window.faceHubHandleSession === 'function') {
          await window.faceHubHandleSession(session);
        }
        return;
      }
      if (event !== 'SIGNED_OUT' && runtime.session?.user) return;

      runtime.session = null;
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
  runtime.error = error;
  console.error('[FaceHUB] Supabase initialization failed:', error);
  window.dispatchEvent(new CustomEvent('facehub:backend-error', { detail: { message: error.message } }));
}