import { getSession, watchAuth, signUp, signIn, sendPasswordReset, updatePassword, signOut, ensureProfile, getProfile, loadFeed, createPost, togglePostReaction, addComment, loadComments, followUser, unfollowUser, searchProfiles, loadStories, createStory, loadNotifications, markNotificationsRead, createConversation, loadConversations, loadMessages, sendMessage, toggleBookmark, deletePost, updateProfile, uploadProfileImage, loadPageDashboard, createPage, createPagePost, updatePageSettings, uploadPageImage, setPagePostPinned, deletePagePost, followPage, unfollowPage, loadChannelDashboard, listPublicChannels, joinPublicChannel, leaveChannel, createChannel, updateChannelSettings, sendChannelBroadcast, createChannelPoll, voteChannelPoll, setChannelMessagePinned, deleteChannelMessage, updateChannelMessage, supabase } from './backend.js';

const runtime = { ready: false, session: null, error: null };
window.FaceHUB = window.FaceHUB || {};
window.FaceHUB.runtime = runtime;
window.FaceHUB.api = { signUp, signIn, sendPasswordReset, updatePassword, signOut, ensureProfile, getProfile, loadFeed, createPost, togglePostReaction, addComment, loadComments, followUser, unfollowUser, searchProfiles, loadStories, createStory, loadNotifications, markNotificationsRead, createConversation, loadConversations, loadMessages, sendMessage, toggleBookmark, deletePost, updateProfile, uploadProfileImage, loadPageDashboard, createPage, createPagePost, updatePageSettings, setPagePostPinned, deletePagePost, followPage, unfollowPage, loadChannelDashboard, listPublicChannels, joinPublicChannel, leaveChannel, createChannel, updateChannelSettings, sendChannelBroadcast, createChannelPoll, voteChannelPoll, setChannelMessagePinned, deleteChannelMessage, updateChannelMessage, supabase };

try {
  runtime.session = await getSession();
  runtime.ready = true;
  window.dispatchEvent(new CustomEvent('facehub:backend-ready', { detail: runtime }));
  if (typeof window.faceHubHandleSession === 'function') {
    await window.faceHubHandleSession(runtime.session);
  }
  watchAuth((event, session) => {
    runtime.session = session;
    if (event === 'PASSWORD_RECOVERY') window.dispatchEvent(new CustomEvent('facehub:password-recovery'));
    window.dispatchEvent(new CustomEvent('facehub:auth-state', { detail: { session } }));
    if (typeof window.faceHubHandleSession === 'function') {
      Promise.resolve(window.faceHubHandleSession(session)).catch(error => console.error('[FaceHUB] Session update failed:', error));
    }
  });
} catch (error) {
  runtime.error = error;
  console.error('[FaceHUB] Supabase initialization failed:', error);
  window.dispatchEvent(new CustomEvent('facehub:backend-error', { detail: { message: error.message } }));
}
