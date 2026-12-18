import { getSession, confirmSession, watchAuth, signUp, signIn, signOut, sendPasswordReset, ensureProfile, getProfile, loadFeed, createPost, togglePostReaction, addComment, loadComments, followUser, unfollowUser, searchProfiles, loadStories, createStory, loadNotifications, markNotificationsRead, createConversation, loadConversations, loadMessages, sendMessage, toggleBookmark, deletePost, updateProfile, uploadProfileImage, loadPageDashboard, createPage, createPagePost, uploadPageBranding, updatePageSettings, setPagePostPinned, deletePagePost, followPage, unfollowPage, loadChannelDashboard, createChannel, updateChannelSettings, sendChannelBroadcast, createChannelPoll, voteChannelPoll, setChannelMessagePinned, deleteChannelMessage, supabase } from './backend.js';

const runtime = { ready: false, session: null, error: null };
window.FaceHUB = window.FaceHUB || {};
window.FaceHUB.runtime = runtime;
window.FaceHUB.api = { signUp, signIn, signOut, confirmSession, sendPasswordReset, ensureProfile, getProfile, loadFeed, createPost, togglePostReaction, addComment, loadComments, followUser, unfollowUser, searchProfiles, loadStories, createStory, loadNotifications, markNotificationsRead, createConversation, loadConversations, loadMessages, sendMessage, toggleBookmark, deletePost, updateProfile, uploadProfileImage, loadPageDashboard, createPage, createPagePost, uploadPageBranding, updatePageSettings, setPagePostPinned, deletePagePost, followPage, unfollowPage, loadChannelDashboard, createChannel, updateChannelSettings, sendChannelBroadcast, createChannelPoll, voteChannelPoll, setChannelMessagePinned, deleteChannelMessage, supabase };

let lastAppliedSessionId;
let hasAppliedInitialSession = false;
let sessionQueue = Promise.resolve();
let authEventGeneration = 0;

async function applySession(session) {
  const eventGeneration = ++authEventGeneration;
  const requestedUserId = session?.user?.id || null;
  if (requestedUserId) {
    try {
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
  sessionQueue = sessionQueue
    .catch(error => console.error('[FaceHUB] Previous session transition failed:', error))
    .then(() => {
      if (typeof window.faceHubHandleSession === 'function') {
        return window.faceHubHandleSession(session || null);
      }
    })
    .catch(error => {
      if (lastAppliedSessionId === userId) { lastAppliedSessionId = undefined; hasAppliedInitialSession = false; }
      console.error('[FaceHUB] Session transition failed:', error);
    });
}

try {
  // Read the persisted session once, then subscribe. Supabase may emit the same
  // INITIAL_SESSION event after subscription; applySession deduplicates it.
  const initialSession = await getSession();
  runtime.ready = true;
  await applySession(initialSession);
  watchAuth((event, session) => {
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED' || event === 'INITIAL_SESSION') {
      applySession(session).catch(error => {
        console.error('[FaceHUB] Could not confirm the active account:', error);
        runtime.session = null;
        lastAppliedSessionId = null;
        if (typeof window.faceHubHandleSession === 'function') window.faceHubHandleSession(null);
      });
    }
  });
  await sessionQueue;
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