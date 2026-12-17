import { getSession, watchAuth, signUp, signIn, signOut, ensureProfile, getProfile, loadFeed, createPost, togglePostReaction, addComment, loadComments, followUser, unfollowUser, searchProfiles, loadStories, createStory, loadNotifications, markNotificationsRead, createConversation, loadConversations, loadMessages, sendMessage, toggleBookmark, deletePost, updateProfile, uploadProfileImage, loadPageDashboard, createPage, createPagePost, updatePageSettings, setPagePostPinned, deletePagePost, followPage, unfollowPage, loadChannelDashboard, createChannel, updateChannelSettings, sendChannelBroadcast, createChannelPoll, voteChannelPoll, setChannelMessagePinned, deleteChannelMessage, supabase } from './backend.js';

const runtime = { ready: false, session: null, error: null };
window.FaceHUB = window.FaceHUB || {};
window.FaceHUB.runtime = runtime;
window.FaceHUB.api = { signUp, signIn, signOut, ensureProfile, getProfile, loadFeed, createPost, togglePostReaction, addComment, loadComments, followUser, unfollowUser, searchProfiles, loadStories, createStory, loadNotifications, markNotificationsRead, createConversation, loadConversations, loadMessages, sendMessage, toggleBookmark, deletePost, updateProfile, uploadProfileImage, loadPageDashboard, createPage, createPagePost, updatePageSettings, setPagePostPinned, deletePagePost, followPage, unfollowPage, loadChannelDashboard, createChannel, updateChannelSettings, sendChannelBroadcast, createChannelPoll, voteChannelPoll, setChannelMessagePinned, deleteChannelMessage, supabase };

// Subscribe before the initial session read. This closes the startup race where an
// auth event could arrive while profile/feed loading was still in progress.
let authEventSeen = false;
let lastAppliedUser = undefined;
let sessionWork = Promise.resolve();
function applySession(session) {
  const userId = session?.user?.id || null;
  if (userId === lastAppliedUser) return sessionWork;
  lastAppliedUser = userId;
  runtime.session = session || null;
  sessionWork = sessionWork
    .catch(() => {})
    .then(async () => {
      if (typeof window.faceHubHandleSession === 'function') {
        await window.faceHubHandleSession(runtime.session);
      }
    })
    .catch(error => {
      console.error('[FaceHUB] Session UI update failed:', error);
      const login = document.getElementById('login-screen');
      const message = document.getElementById('login-error');
      if (!runtime.session && login) login.classList.remove('hidden');
      if (message && !runtime.session) {
        message.textContent = 'Your session could not be restored. Please log in again.';
        message.classList.remove('hidden');
      }
    });
  return sessionWork;
}

try {
  const authSubscription = watchAuth((event, session) => {
    authEventSeen = true;
    runtime.session = session || null;
    window.dispatchEvent(new CustomEvent('facehub:auth-state', { detail: { event, session: runtime.session } }));
    if (runtime.ready) void applySession(runtime.session);
  });
  runtime.authSubscription = authSubscription?.data?.subscription || authSubscription?.subscription || null;

  const storedSession = await getSession();
  // If the auth listener already delivered an event, prefer its freshest value.
  if (!authEventSeen) runtime.session = storedSession || null;
  runtime.ready = true;
  window.dispatchEvent(new CustomEvent('facehub:backend-ready', { detail: runtime }));
  await applySession(runtime.session);
} catch (error) {
  runtime.error = error;
  runtime.ready = false;
  console.error('[FaceHUB] Supabase initialization failed:', error);
  window.dispatchEvent(new CustomEvent('facehub:backend-error', { detail: { message: error?.message || 'Unable to initialize secure services.' } }));
}
