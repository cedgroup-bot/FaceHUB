import { getSession, confirmSession, watchAuth, signUp, signIn, signOut, sendPasswordReset, ensureProfile, getProfile, loadFeed, createPost, togglePostReaction, addComment, loadComments, followUser, unfollowUser, searchProfiles, loadStories, createStory, loadNotifications, markNotificationsRead, createConversation, loadConversations, loadMessages, sendMessage, toggleBookmark, deletePost, updateProfile, uploadProfileImage, loadPageDashboard, createPage, createPagePost, uploadPageBranding, updatePageSettings, setPagePostPinned, deletePagePost, followPage, unfollowPage, loadChannelDashboard, createChannel, updateChannelSettings, sendChannelBroadcast, createChannelPoll, voteChannelPoll, setChannelMessagePinned, deleteChannelMessage, supabase } from './backend.js';

const runtime = { ready: false, session: null, error: null };
window.FaceHUB = window.FaceHUB || {};
window.FaceHUB.runtime = runtime;
window.FaceHUB.api = { signUp, signIn, signOut, confirmSession, sendPasswordReset, ensureProfile, getProfile, loadFeed, createPost, togglePostReaction, addComment, loadComments, followUser, unfollowUser, searchProfiles, loadStories, createStory, loadNotifications, markNotificationsRead, createConversation, loadConversations, loadMessages, sendMessage, toggleBookmark, deletePost, updateProfile, uploadProfileImage, loadPageDashboard, createPage, createPagePost, uploadPageBranding, updatePageSettings, setPagePostPinned, deletePagePost, followPage, unfollowPage, loadChannelDashboard, createChannel, updateChannelSettings, sendChannelBroadcast, createChannelPoll, voteChannelPoll, setChannelMessagePinned, deleteChannelMessage, supabase };

let lastAppliedSessionId;
let hasAppliedInitialSession = false;
let authEventGeneration = 0;

async function applySession(session, eventGeneration) {
  const requestedUserId = session?.user?.id || null;
  if (requestedUserId) {
    try {
      // This runs outside Supabase's auth callback lock. Never call getSession/getUser
      // from inside onAuthStateChange; doing so can deadlock auth event delivery.
      const confirmed = await confirmSession(requestedUserId);
      if (eventGeneration !== authEventGeneration) return;
      session = confirmed;
    } catch (error) {
      if (eventGeneration !== authEventGeneration) return;
      throw error;
    }
  }
  if (eventGeneration !== authEventGeneration) return;
  const userId = session?.user?.id || null;
  if (hasAppliedInitialSession && userId === lastAppliedSessionId) return;
  hasAppliedInitialSession = true;
  lastAppliedSessionId = userId;
  runtime.session = session || null;

  // Do not serialize account transitions behind slow feed/chat requests. The UI
  // handler has its own generation guard and must immediately supersede stale loads.
  try {
    if (typeof window.faceHubHandleSession === 'function') {
      await window.faceHubHandleSession(session || null);
    }
  } catch (error) {
    if (eventGeneration !== authEventGeneration) return;
    if (lastAppliedSessionId === userId) {
      lastAppliedSessionId = undefined;
      hasAppliedInitialSession = false;
      runtime.session = null;
      if (typeof window.faceHubHandleSession === 'function') {
        await window.faceHubHandleSession(null);
      }
    }
    console.error('[FaceHUB] Session transition failed:', error);
  }
}

function queueAuthEvent(session) {
  // Increment synchronously so any in-flight confirmation or initial getSession
  // result becomes stale before the deferred work starts.
  const eventGeneration = ++authEventGeneration;
  // Supabase invokes auth listeners while holding internal auth coordination.
  // Deferring avoids re-entering the client from that callback.
  setTimeout(() => {
    applySession(session, eventGeneration).catch(error => {
      if (eventGeneration !== authEventGeneration) return;
      console.error('[FaceHUB] Could not confirm the active account:', error);
      runtime.session = null;
      lastAppliedSessionId = null;
      hasAppliedInitialSession = true;
      if (typeof window.faceHubHandleSession === 'function') {
        window.faceHubHandleSession(null);
      }
    });
  }, 0);
}

try {
  // Subscribe first to close the race where an auth change occurs between the
  // initial persisted-session read and listener registration.
  watchAuth((event, session) => {
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED' || event === 'INITIAL_SESSION') {
      queueAuthEvent(session);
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