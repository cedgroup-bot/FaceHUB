import { App } from '@capacitor/app';
import { getSession, watchAuth, signUp, signIn, signOut, sendPasswordReset, ensureProfile, getProfile, loadFeed, createPost, togglePostReaction, addComment, loadComments, followUser, unfollowUser, searchProfiles, loadStories, createStory, deleteStory, loadNotifications, markNotificationsRead, createConversation, loadConversations, loadMessages, sendMessage, toggleBookmark, deletePost, updateProfile, uploadProfileImage, loadPageDashboard, searchPublicPages, loadFollowedPages, loadPublicPageById, loadPagePostById, createPage, createPagePost, createPagePostRepost, deletePagePostRepost, addPageAdmin, removePageAdmin, uploadPageBranding, updatePageSettings, setPagePostPinned, updatePagePost, deletePagePost, loadPagePostEngagement, setPagePostReaction, addPagePostComment, updatePagePostComment, deletePagePostComment, retryPageMediaCleanup, followPage, unfollowPage, loadChannelDashboard, createChannel, updateChannelSettings, sendChannelBroadcast, createChannelPoll, voteChannelPoll, setChannelMessagePinned, deleteChannelMessage, supabase } from './backend.js';

const runtime = { ready: false, session: null, error: null };
window.FaceHUB = window.FaceHUB || {};
window.FaceHUB.runtime = runtime;
window.FaceHUB.api = { signUp, signIn, signOut, sendPasswordReset, ensureProfile, getProfile, loadFeed, createPost, togglePostReaction, addComment, loadComments, followUser, unfollowUser, searchProfiles, loadStories, createStory, deleteStory, loadNotifications, markNotificationsRead, createConversation, loadConversations, loadMessages, sendMessage, toggleBookmark, deletePost, updateProfile, uploadProfileImage, loadPageDashboard, loadFollowedPages, loadPublicPageById, loadPagePostById, createPage, createPagePost, createPagePostRepost, deletePagePostRepost, addPageAdmin, removePageAdmin, uploadPageBranding, updatePageSettings, setPagePostPinned, updatePagePost, deletePagePost, loadPagePostEngagement, setPagePostReaction, addPagePostComment, updatePagePostComment, deletePagePostComment, retryPageMediaCleanup, followPage, unfollowPage, loadChannelDashboard, createChannel, updateChannelSettings, sendChannelBroadcast, createChannelPoll, voteChannelPoll, setChannelMessagePinned, deleteChannelMessage, supabase };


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
let sessionQueue = Promise.resolve();

function applySession(session) {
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
    .catch(error => console.error('[FaceHUB] Session transition failed:', error));
  if (session?.user) {
    retryPageMediaCleanup().catch(error => {
      console.warn('[FaceHUB] Page media cleanup retry deferred:', error.message);
    });
  }
}

try {
  // Read the persisted session once, then subscribe. Supabase may emit the same
  // INITIAL_SESSION event after subscription; applySession deduplicates it.
  const initialSession = await getSession();
  runtime.ready = true;
  applySession(initialSession);
  watchAuth((event, session) => {
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED' || event === 'INITIAL_SESSION') {
      applySession(session);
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