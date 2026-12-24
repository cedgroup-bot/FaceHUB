import { createClient } from '@supabase/supabase-js';
import { createSignedMediaUrlMap, createRepostMedia, resolveFeedMediaUrl } from './feed-media-signing.js';
import { createVideoThumbnailBlob } from './video-thumbnail.js';
import { toChronologicalMessengerMessages, toMessengerMessageView } from './messenger-history.js';
import { sortProfileReposts } from './profile-reposts.js';

const config = window.FACEHUB_CONFIG || {};
if (!config.supabaseUrl || !config.supabasePublishableKey) {
  throw new Error('FaceHUB Supabase configuration is missing.');
}

// Canonical deployed FaceHUB URL used by email confirmation and password recovery.
const AUTH_REDIRECT_URL = 'https://cedgroup-bot.github.io/FaceHUB/';

export const supabase = createClient(config.supabaseUrl, config.supabasePublishableKey, {
  auth: { storage: window.localStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

// A password update is permitted only in the same in-memory flow that verified
// a Supabase recovery OTP. This prevents stale UI state or an ordinary login
// session from authorizing a recovery password change.
let verifiedRecoveryUserId = null;

// Profile data decorates social records; it must not control whether durable
// posts, Stories, comments, messages, or notifications are displayed.
async function loadOptionalProfiles(ids, context, columns = 'id, display_name, avatar_url') {
  const uniqueIds = [...new Set((ids || []).filter(id => typeof id === 'string' && id))];
  if (!uniqueIds.length) return new Map();
  try {
    const { data, error } = await supabase.from('profiles')
      .select(columns).in('id', uniqueIds);
    if (error) throw error;
    return new Map((data || []).map(profile => [profile.id, profile]));
  } catch (error) {
    console.warn('[FaceHUB] Optional ' + context + ' profile lookup failed:', error?.message || error);
    return new Map();
  }
}

// Coalesce overlapping create taps/retries from the same signed-in account.
// The lock is released after completion so a later intentional creation remains possible.
const inFlightSocialCreations = new Map();
function runSocialCreationOnce(key, operation) {
  if (inFlightSocialCreations.has(key)) return inFlightSocialCreations.get(key);
  const pending = Promise.resolve().then(operation).finally(() => {
    if (inFlightSocialCreations.get(key) === pending) inFlightSocialCreations.delete(key);
  });
  inFlightSocialCreations.set(key, pending);
  return pending;
}

export async function getSession() {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session;
}

export async function confirmSession(expectedUserId) {
  if (!expectedUserId) throw new Error('A signed-in account is required.');
  // getSession reads the persisted Supabase session and lets the SDK refresh it
  // when needed. Do not require a separate getUser network round-trip just to
  // restore the app shell: a temporary connection failure must not look like logout.
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  const session = data.session;
  if (!session || session.user?.id !== expectedUserId) {
    throw new Error('Your FaceHUB session is no longer available. Please sign in again.');
  }
  return session;
}

export async function signUp({ email, password, displayName }) {
  const { data, error } = await supabase.auth.signUp({
    email: email.trim().toLowerCase(),
    password,
    options: {
      data: { display_name: displayName.trim() },
      emailRedirectTo: AUTH_REDIRECT_URL
    }
  });
  if (error) throw error;
  if (data.user && data.session) await ensureProfile(data.user, displayName);
  return data;
}

export async function verifySignupOtp({ email, token, displayName }) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const cleanToken = String(token || '').replace(/\s+/g, '');
  if (!normalizedEmail) throw new Error('Enter your email address first.');
  if (!/^\d{6}$/.test(cleanToken)) throw new Error('Enter the 6-digit verification code.');
  const { data, error } = await supabase.auth.verifyOtp({
    email: normalizedEmail,
    token: cleanToken,
    type: 'signup'
  });
  if (error) throw error;
  if (!data.session || !data.user) throw new Error('The code was accepted but no signed-in session was returned. Please log in.');
  await ensureProfile(data.user, displayName);
  return data;
}

export async function resendSignupOtp(email) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail) throw new Error('Enter your email address first.');
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email: normalizedEmail,
    options: { emailRedirectTo: AUTH_REDIRECT_URL }
  });
  if (error) throw error;
  return true;
}

export async function sendPasswordReset(email) {
  // A new reset request invalidates any earlier in-memory recovery authorization,
  // even if the network request fails.
  verifiedRecoveryUserId = null;
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail) throw new Error('Enter your email address first.');
  const { error } = await supabase.auth.resetPasswordForEmail(normalizedEmail, { redirectTo: AUTH_REDIRECT_URL });
  if (error) throw error;
  return true;
}

export async function verifyPasswordResetOtp(email, token) {
  // Never let a failed or malformed new verification reuse an older approval.
  verifiedRecoveryUserId = null;
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const cleanToken = String(token || '').replace(/\s+/g, '');
  if (!normalizedEmail) throw new Error('Enter your account email address first.');
  if (!/^\d{6}$/.test(cleanToken)) throw new Error('Enter the 6-digit reset code.');
  const { data, error } = await supabase.auth.verifyOtp({
    email: normalizedEmail,
    token: cleanToken,
    type: 'recovery'
  });
  if (error) throw error;
  if (!data.session || !data.user?.id) throw new Error('The reset code was accepted but no recovery session was returned. Request a new code.');
  verifiedRecoveryUserId = data.user.id;
  return { verified: true };
}

export async function updatePassword(password) {
  const cleanPassword = String(password || '');
  if (cleanPassword.length < 8) throw new Error('Use at least 8 characters for your new password.');
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  if (!verifiedRecoveryUserId || sessionData.session?.user?.id !== verifiedRecoveryUserId) {
    throw new Error('Verify a fresh 6-digit password recovery code before changing your password.');
  }
  // Consume the one-time in-memory authorization before the network mutation.
  // If the request fails, require the user to verify a fresh recovery code.
  verifiedRecoveryUserId = null;
  const { error } = await supabase.auth.updateUser({ password: cleanPassword });
  if (error) throw error;
  return true;
}

export async function signIn({ email, password }) {
  // A normal login/account switch must not inherit recovery authorization.
  verifiedRecoveryUserId = null;
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(), password
  });
  if (error) throw error;
  return data;
}

export async function signOut() {
  verifiedRecoveryUserId = null;
  // Local scope clears this device immediately and preserves sessions on other devices.
  // Supabase may return a network error if remote refresh-token revocation fails; verify
  // that the local session is gone before deciding whether sign-out actually failed.
  const { error } = await supabase.auth.signOut({ scope: 'local' });
  if (!error) return { signedOut: true, remoteRevocation: 'confirmed' };
  const { data, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  if (data.session) throw error;
  console.warn('[FaceHUB] Local sign-out completed; remote refresh-token revocation may be pending:', error.message || error);
  return { signedOut: true, remoteRevocation: 'unconfirmed' };
}

export async function retryPageMediaCleanup() {
  const { data, error } = await supabase.functions.invoke('page-media-cleanup', { body: {} });
  if (error) throw error;
  return data || { completed: 0, failed: 0, checked: 0 };
}

export async function ensureProfile(user, fallbackName = '') {
  if (!user?.id) throw new Error('A signed-in account is required.');
  const existing = await getProfile(user.id);
  if (existing) return existing;
  const displayName = fallbackName || user.user_metadata?.display_name || user.email?.split('@')[0] || 'FaceHUB member';
  const { data, error } = await supabase.from('profiles').insert({
    id: user.id, display_name: displayName
  }).select().single();
  if (error) throw error;
  return data;
}

export async function getProfile(userId) {
  const { data, error } = await supabase.from('profiles')
    .select('id, display_name, username, bio, avatar_url, cover_url, location, website, work, education, hometown, relationship, status_note, created_at')
    .eq('id', userId).maybeSingle();
  if (error) throw error;
  return data;
}

// Realtime events are invalidation signals only. The Feed is reloaded through
// loadFeed(), so the active user's RLS policies remain the authorization boundary.
export function watchFeedPosts(userId, onChange) {
  if (!userId || typeof onChange !== 'function') return () => {};
  let active = true;
  let timer = null;
  const notify = () => {
    if (!active) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      timer = null;
      if (!active) return;
      try {
        await onChange();
      } catch (error) {
        if (active) console.warn('[FaceHUB] Realtime Feed refresh failed:', error?.message || error);
      }
    }, 300);
  };
  const channel = supabase.channel('facehub:feed-posts:' + userId)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'posts' }, notify)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'page_posts' }, notify)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'page_followers' }, notify)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'page_post_reposts' }, notify)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'post_media' }, notify)
    .subscribe(status => {
      if (status === 'SUBSCRIBED') notify();
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        console.warn('[FaceHUB] Feed Realtime channel status:', status);
      }
    });
  return () => {
    active = false;
    if (timer) clearTimeout(timer);
    timer = null;
    supabase.removeChannel(channel).catch(error => {
      console.warn('[FaceHUB] Could not close Feed Realtime channel:', error?.message || error);
    });
  };
}

export async function loadFeed({ limit = 30, before = null } = {}) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 30, 50));
  let query = supabase.from('posts')
    .select('id, author_id, body, visibility, created_at, post_media(id, storage_path, media_type, mime_type, position), post_reactions(user_id, reaction), bookmarks(user_id), comments(id)')
    .order('created_at', { ascending: false }).limit(safeLimit);
  if (before) query = query.lt('created_at', before);
  const { data: posts, error } = await query;
  if (error) throw error;
  // The persisted SDK session already identifies the caller. Avoid an
  // additional auth network round-trip on every Feed refresh; RLS still
  // authorizes every data query using the access token.
  const session = await getSession();
  const currentUserId = session?.user?.id;
  if (!currentUserId) throw new Error('Sign in to load your Feed.');

  // Fetch independent Feed decorations together instead of serializing four
  // round-trips behind one another. Posts remain authoritative if optional
  // metadata or repost lookups fail.
  const authorIds = [...new Set((posts || []).map(post => post.author_id).filter(Boolean))];
  const feedPostIds = (posts || []).map(post => post.id);
  const [profilesResult, followsResult, repostCountsResult, persistedRepostsResult] = await Promise.allSettled([
    authorIds.length
      ? supabase.from('profiles').select('id, display_name, avatar_url').in('id', authorIds)
      : Promise.resolve({ data: [], error: null }),
    supabase.from('follows').select('following_id').eq('follower_id', currentUserId),
    feedPostIds.length
      ? supabase.from('post_reposts').select('source_post_id').in('source_post_id', feedPostIds)
      : Promise.resolve({ data: [], error: null }),
    supabase.from('post_reposts')
      .select('id, source_post_id, user_id, caption, created_at, source:posts!inner(id, author_id, body, visibility, created_at, post_media(id, storage_path, media_type, position))')
      .order('created_at', { ascending: false }).limit(safeLimit)
  ]);

  const optionalData = (result, context) => {
    if (result.status === 'rejected') {
      console.warn('[FaceHUB] Optional Feed ' + context + ' failed:', result.reason?.message || result.reason);
      return [];
    }
    if (result.value.error) {
      console.warn('[FaceHUB] Optional Feed ' + context + ' failed:', result.value.error.message);
      return [];
    }
    return result.value.data || [];
  };
  const profiles = optionalData(profilesResult, 'author metadata');
  const follows = optionalData(followsResult, 'follow metadata');
  const repostRows = optionalData(repostCountsResult, 'repost counts');
  const persistedReposts = optionalData(persistedRepostsResult, 'reposts');
  const profileById = new Map(profiles.map(profile => [profile.id, profile]));
  const followingIds = new Set(follows.map(row => row.following_id));
  const feedRepostCounts = new Map();
  for (const row of repostRows) {
    feedRepostCounts.set(row.source_post_id, (feedRepostCounts.get(row.source_post_id) || 0) + 1);
  }

  // Mint all regular Feed and personal-repost media URLs in one deduplicated request.
  const firstMediaByPost = new Map((posts || []).map(post => [
    post.id, [...(post.post_media || [])].sort((a, b) => a.position - b.position)[0] || null
  ]));
  const firstMediaByRepost = new Map((persistedReposts || []).map(row => [
    row.id, [...(row.source?.post_media || [])].sort((a, b) => a.position - b.position)[0] || null
  ]));
  const findPosterPath = (media, rows) => media?.media_type === 'video'
    ? (rows || []).find(item => item.storage_path === media.storage_path + '.thumbnail.jpg')?.storage_path || null
    : null;
  const posterPathByPost = new Map((posts || []).map(post => [
    post.id, findPosterPath(firstMediaByPost.get(post.id), post.post_media)
  ]));
  const posterPathByRepost = new Map((persistedReposts || []).map(row => [
    row.id, findPosterPath(firstMediaByRepost.get(row.id), row.source?.post_media)
  ]));
  const feedMediaPaths = [
    ...[...firstMediaByPost.values(), ...firstMediaByRepost.values()].filter(Boolean).map(item => item.storage_path),
    ...[...posterPathByPost.values(), ...posterPathByRepost.values()].filter(Boolean)
  ];
  const feedMediaUrls = await signedSocialMediaBatch(feedMediaPaths);

  const regularPosts = await Promise.all((posts || []).map(async post => {
    const author = profileById.get(post.author_id);
    const firstMedia = firstMediaByPost.get(post.id);
    const media = firstMedia ? {
      type: firstMedia.media_type,
      url: feedMediaUrls.get(firstMedia.storage_path) || null,
      storagePath: firstMedia.storage_path,
      ...(posterPathByPost.get(post.id)
        ? { thumbnailUrl: feedMediaUrls.get(posterPathByPost.get(post.id)) || null }
        : {})
    } : null;
    const reactions = post.post_reactions || [];
    return {
      id: post.id,
      createdAt: post.created_at,
      author: author?.display_name || 'FaceHUB member',
      avatar: author?.avatar_url || '',
      time: new Date(post.created_at).toLocaleString(),
      text: post.body,
      media,
      likes: reactions.length,
      liked: reactions.some(reaction => reaction.user_id === currentUserId),
      myReaction: reactions.find(reaction => reaction.user_id === currentUserId)?.reaction || null,
      shares: 0,
      reposts: feedRepostCounts.get(post.id) || 0,
      bookmarked: (post.bookmarks || []).some(bookmark => bookmark.user_id === currentUserId),
      isOwn: post.author_id === currentUserId,
      comments: post.comments || [],
      visibility: post.visibility,
      authorId: post.author_id,
      followed: followingIds.has(post.author_id)
    };
  }));

  // Durable personal reposts of regular Feed posts. The source relation is
  // filtered by the source post's RLS, so hidden/private posts cannot leak.
  const repostProfileIds = [...new Set((persistedReposts || []).flatMap(row => [row.user_id, row.source?.author_id]).filter(Boolean))];
  const persistedProfileById = await loadOptionalProfiles(repostProfileIds, 'Feed repost author');
  const postRepostCards = await Promise.all((persistedReposts || []).map(async row => {
    const source = row.source;
    if (!source) return null;
    const reposter = persistedProfileById.get(row.user_id);
    const originalAuthor = persistedProfileById.get(source.author_id);
    const firstMedia = firstMediaByRepost.get(row.id);
    const media = createRepostMedia(firstMedia, feedMediaUrls, posterPathByRepost.get(row.id));
    return {
      id: row.id, sourcePostId: source.id, createdAt: row.created_at,
      author: reposter?.display_name || 'FaceHUB member', avatar: reposter?.avatar_url || '',
      authorId: row.user_id, time: new Date(row.created_at).toLocaleString(),
      text: row.caption || '', isPostRepost: true, isOwn: row.user_id === currentUserId,
      repostOf: { author: originalAuthor?.display_name || 'FaceHUB member', text: source.body || '', media },
      likes: 0, liked: false, shares: 0, reposts: 0, bookmarked: false, comments: []
    };
  }));
  const durablePostReposts = postRepostCards.filter(Boolean);

  let pagePosts = [];
  try {
    const { data: followedPages, error: followedPagesError } = await supabase.from('page_followers')
      .select('page_id').eq('user_id', currentUserId);
    if (followedPagesError) throw followedPagesError;
    const pageIds = (followedPages || []).map(row => row.page_id);
    if (pageIds.length) {
      const { data: pageRows, error: pagePostsError } = await supabase.from('page_posts')
        .select('id, page_id, body, media_path, media_type, created_at, pages!inner(id, name, avatar_path, theme_color)')
        .in('page_id', pageIds).order('created_at', { ascending: false }).limit(Math.min(Number(limit) || 30, 50));
      if (pagePostsError) throw pagePostsError;
      const ids = (pageRows || []).map(row => row.id);
      const pageMediaPaths = (pageRows || []).flatMap(row => [row.pages?.avatar_path, row.media_path]).filter(Boolean);
      // Engagement, repost counts, and all Page media URLs are independent
      // after the page rows are known. Run them together and sign media in one
      // Storage request instead of issuing two signed-URL requests per card.
      const [summaryResult, repostCounts, pageMediaUrls] = await Promise.all([
        ids.length
          ? supabase.rpc('get_page_post_engagement_summary', { p_post_ids: ids })
          : Promise.resolve({ data: [], error: null }),
        loadPagePostRepostCounts(ids),
        signedSocialMediaBatch(pageMediaPaths)
      ]);
      if (summaryResult.error) throw summaryResult.error;
      const summaryById = new Map((summaryResult.data || []).map(row => [row.post_id, row]));
      pagePosts = (pageRows || []).map(row => ({
        id: row.id, createdAt: row.created_at, isPagePost: true, pageId: row.page_id, pageName: row.pages.name,
        author: row.pages.name, avatar: row.pages.avatar_path ? (pageMediaUrls.get(row.pages.avatar_path) || '') : '',
        themeColor: row.pages.theme_color || '#1877F2', text: row.body || '',
        time: new Date(row.created_at).toLocaleString(),
        media: row.media_path ? { type: row.media_type, url: pageMediaUrls.get(row.media_path) || null, storagePath: row.media_path } : null,
        likes: Number(summaryById.get(row.id)?.reaction_count || 0),
        liked: summaryById.get(row.id)?.my_reaction === 'like',
        commentCount: Number(summaryById.get(row.id)?.comment_count || 0),
        reposts: repostCounts.get(row.id) || 0,
        bookmarked: false, isOwn: false
      }));
    }

  } catch (pageFeedError) {
    console.warn('[FaceHUB] Optional followed-Page Feed items unavailable; preserving personal Feed:', pageFeedError?.message || pageFeedError);
  }
  let personalReposts = [];
  try {
    const { data, error: repostsError } = await supabase.from('page_post_reposts')
      .select('id, source_post_id, user_id, caption, created_at, source:page_posts!inner(id, body, media_path, media_type, page:pages!inner(id, name, avatar_path, theme_color))')
      .is('target_page_id', null).order('created_at', { ascending: false }).limit(Math.min(Number(limit) || 30, 50));
    if (repostsError) throw repostsError;
    personalReposts = data || [];
  } catch (pageRepostError) {
    console.warn('[FaceHUB] Optional Page reposts unavailable; preserving other Feed items:', pageRepostError?.message || pageRepostError);
  }
  const repostUserIds = [...new Set(personalReposts.map(row => row.user_id))];
  const pageRepostMediaPaths = personalReposts.map(row => row.source?.media_path).filter(Boolean);
  // Page repost author metadata and source-media signing are independent.
  const [repostProfileById, pageRepostMediaUrls] = await Promise.all([
    loadOptionalProfiles(repostUserIds, 'Page repost author'),
    signedSocialMediaBatch(pageRepostMediaPaths)
  ]);
  const pageRepostCards = personalReposts.map(row => {
    const source = row.source;
    if (!source) return null;
    const profile = repostProfileById.get(row.user_id);
    const media = source.media_path
      ? { type: source.media_type, url: pageRepostMediaUrls.get(source.media_path) || null, storagePath: source.media_path }
      : null;
    return {
      id: row.id, createdAt: row.created_at, author: profile?.display_name || 'FaceHUB member',
      avatar: profile?.avatar_url || '', authorId: row.user_id,
      time: new Date(row.created_at).toLocaleString(), text: row.caption || '',
      isPageRepost: true, sourcePostId: row.source_post_id,
      repostOf: { author: source.page.name, text: source.body || '', media, pageId: source.page.id, postId: source.id },
      likes: 0, liked: false, shares: 0, reposts: 0, bookmarked: false,
      isOwn: row.user_id === currentUserId, comments: []
    };
  });
  return [...regularPosts, ...pagePosts, ...pageRepostCards.filter(Boolean), ...durablePostReposts].sort((a, b) => new Date(b.createdAt || b.time) - new Date(a.createdAt || a.time));
}

export async function createPostRepost(sourcePostId, caption = '') {
  const user = await currentFaceHubUser();
  const sourceId = String(sourcePostId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sourceId)) {
    throw new Error('The original post is invalid.');
  }
  const cleanCaption = String(caption || '').trim();
  if (cleanCaption.length > 3000) throw new Error('Repost captions must be 3,000 characters or fewer.');
  const { data, error } = await supabase.from('post_reposts')
    .insert({ source_post_id: sourceId, user_id: user.id, caption: cleanCaption })
    .select('id, source_post_id, created_at').single();
  if (error?.code === '23505') throw new Error('You have already reposted this post.');
  if (error) throw error;
  return data;
}

export async function deletePostRepost(repostId) {
  const id = String(repostId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('The repost ID is invalid.');
  }
  const { data, error } = await supabase.from('post_reposts').delete()
    .eq('id', id).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('Repost not found or you do not have permission to remove it.');
  return data;
}

const FACEHUB_POST_MEDIA_LIMIT = 100 * 1024 * 1024;
const FACEHUB_POST_MEDIA_TYPES = new Map([
  ['image/jpeg', 'image'], ['image/png', 'image'], ['image/webp', 'image'], ['image/avif', 'image'],
  ['video/mp4', 'video'], ['video/webm', 'video'], ['video/quicktime', 'video']
]);
const FACEHUB_POST_MEDIA_EXTENSIONS = new Map([
  ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['png', 'image/png'],
  ['webp', 'image/webp'], ['avif', 'image/avif'],
  ['mp4', 'video/mp4'], ['webm', 'video/webm'], ['mov', 'video/quicktime']
]);

function resolveFeedMediaType(file) {
  const suppliedType = String(file?.type || '').toLowerCase().split(';')[0].trim();
  const extension = String(file?.name || '').split('.').pop().toLowerCase();
  const canInferMime = !suppliedType || suppliedType === 'application/octet-stream';
  const mimeType = FACEHUB_POST_MEDIA_TYPES.has(suppliedType)
    ? suppliedType
    : (canInferMime ? FACEHUB_POST_MEDIA_EXTENSIONS.get(extension) : null);
  if (!mimeType) {
    throw new Error('This photo or video format is not supported. Use JPG, PNG, WebP, AVIF, MP4, WebM, or MOV.');
  }
  const fileSize = Number(file?.size);
  if (!Number.isFinite(fileSize) || fileSize <= 0 || fileSize > FACEHUB_POST_MEDIA_LIMIT) {
    throw new Error('Feed photos and videos must be larger than 0 bytes and no larger than 100 MB.');
  }
  return { mimeType, mediaType: FACEHUB_POST_MEDIA_TYPES.get(mimeType) };
}

export async function createPost({ body = '', visibility = 'public', files = [] } = {}) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) throw new Error('Your FaceHUB session expired. Sign in again before publishing.');
  if (!Array.isArray(files)) throw new Error('Invalid post media selection.');

  const cleanBody = String(body || '').trim();
  if (!cleanBody && files.length === 0) throw new Error('Write something or attach a photo/video.');
  if (cleanBody.length > 10000) throw new Error('Feed posts must be 10,000 characters or fewer.');
  if (files.length > 10) throw new Error('A Feed post can contain up to 10 media files.');

  // Validate every file before creating a database row, so unsupported media
  // cannot leave a partial/empty post behind.
  const validatedFiles = files.map(file => {
    if (!file || typeof file !== 'object') throw new Error('The selected media file could not be read. Choose it again.');
    return { file, ...resolveFeedMediaType(file) };
  });
  const allowedVisibility = ['public', 'followers', 'private'];
  const safeVisibility = allowedVisibility.includes(visibility) ? visibility : 'public';

  const { data: post, error } = await supabase.from('posts')
    .insert({ author_id: user.id, body: cleanBody, visibility: safeVisibility }).select().single();
  if (error) throw error;

  const uploadedPaths = [];
  try {
    for (let position = 0; position < validatedFiles.length; position++) {
      const { file, mimeType, mediaType } = validatedFiles[position];
      const safeName = String(file.name || 'post-media').replace(/[^a-zA-Z0-9._-]/g, '_');
      const path = `${user.id}/posts/${post.id}/${crypto.randomUUID()}-${safeName}`;
      const upload = await supabase.storage.from('facehub-media').upload(path, file, {
        contentType: mimeType, upsert: false
      });
      if (upload.error) throw new Error(`Photo/video upload failed: ${upload.error.message}`);

      uploadedPaths.push(path);

      // Store a reusable private poster beside the source video. Its own
      // post_media row makes the existing per-post Storage read policy authorize
      // the poster for the same viewers as the original video.
      let thumbnailPath = null;
      if (mediaType === 'video') {
        const thumbnail = await createVideoThumbnailBlob(file);
        if (thumbnail) {
          const candidatePath = path + '.thumbnail.jpg';
          const thumbnailUpload = await supabase.storage.from('facehub-media').upload(candidatePath, thumbnail, {
            contentType: 'image/jpeg', upsert: false
          });
          if (thumbnailUpload.error) {
            console.warn('[FaceHUB] Video thumbnail upload skipped:', thumbnailUpload.error.message);
          } else {
            thumbnailPath = candidatePath;
            uploadedPaths.push(thumbnailPath);
          }
        }
      }

      const mediaInsert = await supabase.from('post_media').insert({
        post_id: post.id, owner_id: user.id, storage_path: path,
        media_type: mediaType, mime_type: mimeType, byte_size: file.size, position
      });
      if (mediaInsert.error) throw new Error(`Post media could not be saved: ${mediaInsert.error.message}`);

      if (thumbnailPath) {
        const posterRow = await supabase.from('post_media').insert({
          post_id: post.id, owner_id: user.id, storage_path: thumbnailPath,
          media_type: 'image', mime_type: 'image/jpeg', byte_size: thumbnail.size, position: 1000 + position
        });
        if (posterRow.error) {
          console.warn('[FaceHUB] Video thumbnail metadata could not be saved; poster will be omitted:', posterRow.error.message);
          const cleanup = await supabase.storage.from('facehub-media').remove([thumbnailPath]);
          if (cleanup.error) console.warn('[FaceHUB] Orphan poster cleanup failed:', cleanup.error.message);
          uploadedPaths.splice(uploadedPaths.indexOf(thumbnailPath), 1);
          thumbnailPath = null;
        }
      }
    }
  } catch (publishError) {
    const rollback = await supabase.from('posts').delete()
      .eq('id', post.id).eq('author_id', user.id);
    if (uploadedPaths.length) {
      const cleanup = await supabase.storage.from('facehub-media').remove(uploadedPaths);
      if (cleanup.error) console.warn('[FaceHUB] Failed post media cleanup:', cleanup.error.message);
    }
    if (rollback.error) console.error('[FaceHUB] Failed post rollback:', rollback.error.message);
    throw publishError;
  }
  return post;
}


export async function loadPostById(postId) {
  const cleanPostId = String(postId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cleanPostId)) {
    throw new Error('The shared post is invalid.');
  }
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  const userId = authData.user?.id;
  if (!userId) throw new Error('Sign in to open a shared post.');
  const { data: post, error } = await supabase.from('posts')
    .select('id, author_id, body, visibility, created_at, post_media(id, storage_path, media_type, position), post_reactions(user_id, reaction), bookmarks(user_id), comments(id)')
    .eq('id', cleanPostId).maybeSingle();
  if (error) throw error;
  if (!post) throw new Error('This post is unavailable or you do not have permission to view it.');
  const [{ data: author, error: authorError }, { data: follows, error: followsError }] = await Promise.all([
    supabase.from('profiles').select('id, display_name, avatar_url').eq('id', post.author_id).maybeSingle(),
    supabase.from('follows').select('following_id').eq('follower_id', userId).eq('following_id', post.author_id).maybeSingle()
  ]);
  if (authorError) throw authorError;
  if (followsError) throw followsError;
  const firstMedia = [...(post.post_media || [])].sort((a, b) => a.position - b.position)[0];
  let media = null;
  if (firstMedia) {
    const { data: signed, error: signedError } = await supabase.storage.from('facehub-media')
      .createSignedUrl(firstMedia.storage_path, 3600);
    if (signedError) throw signedError;
    let thumbnailUrl = null;
    if (firstMedia.media_type === 'video') {
      const posterRow = (post.post_media || []).find(item =>
        item.storage_path === firstMedia.storage_path + '.thumbnail.jpg');
      if (posterRow) {
        const thumbnail = await supabase.storage.from('facehub-media')
          .createSignedUrl(posterRow.storage_path, 3600);
        if (!thumbnail.error) thumbnailUrl = thumbnail.data?.signedUrl || null;
      }
    }
    media = {
      type: firstMedia.media_type, url: signed.signedUrl, storagePath: firstMedia.storage_path,
      ...(firstMedia.media_type === 'video' ? { thumbnailUrl } : {})
    };
  }
  const reactions = post.post_reactions || [];
  const myReaction = reactions.find(item => item.user_id === userId)?.reaction || null;
  return {
    id: post.id, authorId: post.author_id,
    author: author?.display_name || 'FaceHUB member', avatar: author?.avatar_url || '',
    text: post.body || '', createdAt: post.created_at, time: new Date(post.created_at).toLocaleString(),
    media, likes: reactions.length, liked: !!myReaction, myReaction,
    shares: 0, reposts: 0,
    bookmarked: (post.bookmarks || []).some(item => item.user_id === userId),
    isOwn: post.author_id === userId, comments: post.comments || [],
    visibility: post.visibility, followed: !!follows
  };
}

export async function togglePostReaction(postId, reaction = 'like') {
  const allowedReactions = new Set(['like', 'love', 'care', 'haha', 'wow', 'sad', 'angry']);
  if (!allowedReactions.has(String(reaction || '').toLowerCase())) {
    throw new Error('Choose a valid reaction.');
  }
  const cleanPostId = String(postId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cleanPostId)) {
    throw new Error('The post is invalid or no longer available.');
  }
  reaction = String(reaction).toLowerCase();
  postId = cleanPostId;
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const userId = userData.user?.id;
  if (!userId) throw new Error('Sign in before reacting.');
  const { data: existing, error } = await supabase.from('post_reactions')
    .select('reaction').eq('post_id', postId).eq('user_id', userId).maybeSingle();
  if (error) throw error;
  if (existing?.reaction === reaction) {
    const removed = await supabase.from('post_reactions').delete().eq('post_id', postId).eq('user_id', userId);
    if (removed.error) throw removed.error;
    return false;
  }
  if (existing) {
    // Update the existing row atomically. Deleting then inserting creates a
    // gap where the reaction disappears and concurrent taps can collide.
    const updated = await supabase.from('post_reactions')
      .update({ reaction }).eq('post_id', postId).eq('user_id', userId);
    if (updated.error) throw updated.error;
  } else {
    // Conflict-safe insert also covers two devices reacting at the same time.
    const inserted = await supabase.from('post_reactions').upsert(
      { post_id: postId, user_id: userId, reaction },
      { onConflict: 'post_id,user_id' }
    );
    if (inserted.error) throw inserted.error;
  }
  const { data: post, error: postError } = await supabase.from('posts')
    .select('author_id').eq('id', postId).maybeSingle();
  if (!postError && post?.author_id && post.author_id !== userId) {
    await awardAffinitySafely(post.author_id, 'reaction', postId);
  }
  return true;
}

export async function addComment(postId, body) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!userData.user) throw new Error('Sign in before commenting.');
  const { data, error } = await supabase.from('comments')
    .insert({ post_id: postId, author_id: userData.user.id, body: body.trim() })
    .select().single();
  if (error) throw error;
  const { data: post, error: postError } = await supabase.from('posts')
    .select('author_id').eq('id', postId).maybeSingle();
  if (!postError && post?.author_id && post.author_id !== userData.user.id) {
    await awardAffinitySafely(post.author_id, 'comment', data.id);
  }
  return data;
}

export async function loadComments(postId) {
  const { data: comments, error } = await supabase.from('comments')
    .select('id, author_id, body, created_at').eq('post_id', postId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  const ids = [...new Set((comments || []).map(item => item.author_id))];
  if (!ids.length) return [];
  const byId = await loadOptionalProfiles(ids, 'Story author');
  return comments.map(comment => ({
    ...comment,
    author: byId.get(comment.author_id)?.display_name || 'FaceHUB member'
  }));
}

export async function followUser(targetUserId) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!userData.user) throw new Error('Sign in before following people.');
  const { error } = await supabase.from('follows').insert({
    follower_id: userData.user.id, following_id: targetUserId
  });
  if (error && error.code !== '23505') throw error;
}

export async function unfollowUser(targetUserId) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!userData.user) throw new Error('Sign in before changing follows.');
  const { error } = await supabase.from('follows').delete()
    .eq('follower_id', userData.user.id).eq('following_id', targetUserId);
  if (error) throw error;
}

export async function searchProfiles(searchText, limit = 20, offset = 0) {
  const rawTerm = String(searchText || '').trim().slice(0, 80);
  // Treat PostgREST/SQL pattern metacharacters as separators, not wildcards.
  const term = rawTerm.replace(/^@+/, '').replace(/[%*_,()\"'\\]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!term) return []; // Do not turn punctuation-only input into a match-all search.
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  const userId = authData.user?.id;
  if (!userId) throw new Error('Sign in to search FaceHUB members.');
  const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 50));
  const safeOffset = Math.max(0, Math.min(Number(offset) || 0, 100000));
  const pattern = '%' + term + '%';
  const [profilesResult, blocksResult, relationshipsResult] = await Promise.all([
    supabase.from('profiles')
      .select('id, display_name, username, bio, avatar_url')
      .neq('id', userId)
      .or('display_name.ilike.' + pattern + ',username.ilike.' + pattern)
      .order('display_name', { ascending: true })
      .range(safeOffset, safeOffset + safeLimit - 1),
    supabase.from('blocked_users').select('blocker_id, blocked_id')
      .or('blocker_id.eq.' + userId + ',blocked_id.eq.' + userId),
    supabase.from('friend_requests')
      .select('id, requester_id, recipient_id, status')
      .or('requester_id.eq.' + userId + ',recipient_id.eq.' + userId)
      .in('status', ['pending', 'accepted'])
  ]);
  if (profilesResult.error) throw profilesResult.error;
  if (blocksResult.error) throw blocksResult.error;
  if (relationshipsResult.error) throw relationshipsResult.error;
  const rawProfiles = profilesResult.data || [];
  const blockedIds = new Set((blocksResult.data || []).map(row =>
    row.blocker_id === userId ? row.blocked_id : row.blocker_id
  ));
  const profiles = rawProfiles.filter(profile => !blockedIds.has(profile.id));
  const mutualResult = profiles.length
    ? await supabase.rpc('get_friend_mutual_counts', { p_target_ids: profiles.map(profile => profile.id) })
    : { data: [], error: null };
  if (mutualResult.error) throw mutualResult.error;
  const mutualById = new Map((mutualResult.data || []).map(row => [row.target_user_id, Number(row.mutual_count || 0)]));
  const relationshipByTarget = new Map();
  for (const relation of relationshipsResult.data || []) {
    const targetId = relation.requester_id === userId ? relation.recipient_id : relation.requester_id;
    if (profiles.some(profile => profile.id === targetId)) relationshipByTarget.set(targetId, {
      request_id: relation.id,
      status: relation.status,
      direction: relation.requester_id === userId ? 'outgoing' : 'incoming'
    });
  }
  const results = profiles.map(profile => ({
    ...profile,
    mutual_count: mutualById.get(profile.id) || 0,
    relationship: relationshipByTarget.get(profile.id) || { status: 'none', direction: null }
  }));
  results.hasMore = rawProfiles.length === safeLimit;
  results.nextOffset = safeOffset + rawProfiles.length;
  return results;
}

export async function loadStoryFriends() {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const userId = userData.user?.id;
  if (!userId) throw new Error('Sign in to choose story friends.');
  const [outgoing, incoming] = await Promise.all([
    supabase.from('follows').select('following_id').eq('follower_id', userId),
    supabase.from('follows').select('follower_id').eq('following_id', userId)
  ]);
  if (outgoing.error) throw outgoing.error;
  if (incoming.error) throw incoming.error;
  const followers = new Set((incoming.data || []).map(row => row.follower_id));
  const mutualIds = [...new Set((outgoing.data || []).map(row => row.following_id).filter(id => followers.has(id)))];
  if (!mutualIds.length) return [];
  const byId = await loadOptionalProfiles(mutualIds, 'Story friend');
  return mutualIds.map(id => byId.get(id) || {
    id, display_name: 'FaceHUB member', avatar_url: ''
  }).sort((a, b) => String(a.display_name).localeCompare(String(b.display_name)));
}

export async function loadStories() {
  const { data: stories, error } = await supabase.from('stories')
    .select('id, user_id, media_path, media_type, text_content, background, visibility, caption, caption_x, caption_y, created_at, expires_at')
    .gt('expires_at', new Date().toISOString()).is('archived_at', null)
    .order('created_at', { ascending: false });
  if (error) throw error;
  if (!stories?.length) return [];
  const ids = [...new Set(stories.map(story => story.user_id))];
  const byId = await loadOptionalProfiles(ids, 'Comment author');
  return await Promise.all(stories.map(async story => {
    let mediaUrl = null;
    if (story.media_path) {
      try {
        const { data: signed, error: signedError } = await supabase.storage
          .from('facehub-media').createSignedUrl(story.media_path, 3600);
        if (signedError) throw signedError;
        mediaUrl = signed?.signedUrl || null;
      } catch (mediaError) {
        console.warn('[FaceHUB] Story attachment URL unavailable:', mediaError?.message || mediaError);
      }
    }
    const profile = byId.get(story.user_id);
    return {
      id: story.id, userId: story.user_id, author: profile?.display_name || 'FaceHUB member',
      avatar: profile?.avatar_url || '', createdAt: new Date(story.created_at).getTime(),
      expiresAt: new Date(story.expires_at).getTime(), time: new Date(story.created_at).toLocaleString(),
      media: story.media_type === 'text' ? { type: 'text' } :
        story.media_path ? { type: story.media_type || (/\.(mp4|webm|mov)$/i.test(story.media_path) ? 'video' : 'image'), url: mediaUrl, storagePath: story.media_path } : null,
      text: story.text_content || '', background: story.background || '', caption: story.caption || '',
      captionX: story.caption_x ?? 50, captionY: story.caption_y ?? 82,
      privacy: story.visibility || 'friends', isRemote: true
    };
  }));
}

export async function deleteStory(storyId) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) throw new Error('Sign in before deleting a story.');
  if (!storyId) throw new Error('Story ID is missing.');
  const { data: story, error: findError } = await supabase.from('stories')
    .select('id, user_id, media_path').eq('id', storyId).eq('user_id', user.id).maybeSingle();
  if (findError) throw new Error(`Could not verify story ownership: ${findError.message}`);
  if (!story) throw new Error('Story not found or you do not own it.');
  const { data: deletedStory, error: deleteError } = await supabase.from('stories').delete()
    .eq('id', story.id).eq('user_id', user.id).select('id').maybeSingle();
  if (deleteError) throw new Error(`Could not delete story: ${deleteError.message}`);
  if (!deletedStory) throw new Error('Story was not deleted because ownership could not be confirmed.');
  if (story.media_path) {
    const { error: storageError } = await supabase.storage.from('facehub-media').remove([story.media_path]);
    if (storageError) console.warn('[FaceHUB] Story deleted but media cleanup failed:', storageError.message);
  }
  return true;
}

async function validateStoryAudience(userId, visibility, audienceUserIds = []) {
  const ids = [...new Set((Array.isArray(audienceUserIds) ? audienceUserIds : [])
    .filter(id => typeof id === 'string' && id && id !== userId))];
  if (visibility !== 'custom') return [];
  if (!ids.length) throw new Error('Choose at least one friend for a custom Story audience.');
  const [outgoing, incoming] = await Promise.all([
    supabase.from('follows').select('following_id').eq('follower_id', userId).in('following_id', ids),
    supabase.from('follows').select('follower_id').eq('following_id', userId).in('follower_id', ids)
  ]);
  if (outgoing.error) throw outgoing.error;
  if (incoming.error) throw incoming.error;
  const follows = new Set((outgoing.data || []).map(row => row.following_id));
  const followsBack = new Set((incoming.data || []).map(row => row.follower_id));
  const mutual = ids.filter(id => follows.has(id) && followsBack.has(id));
  if (mutual.length !== ids.length) throw new Error('Custom Story audiences can include only mutual friends. Refresh your friends list and try again.');
  return mutual;
}

async function saveStoryAudience(storyId, audienceUserIds) {
  if (!audienceUserIds.length) return;
  const { error } = await supabase.from('story_custom_audience').insert(
    audienceUserIds.map(userId => ({ story_id: storyId, user_id: userId }))
  );
  if (error) {
    await supabase.from('stories').delete().eq('id', storyId);
    throw new Error(`Story audience could not be saved: ${error.message}`);
  }
}

export async function createStory(file, caption = '', options = {}) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) throw new Error('Sign in before posting a story.');
  if (!file || (!file.type?.startsWith('image/') && !file.type?.startsWith('video/'))) {
    throw new Error('Choose a valid photo or video for your story.');
  }
  if (file.size > 50 * 1024 * 1024) throw new Error('Story media must be 50 MB or smaller.');
  const visibility = ['public', 'friends', 'custom'].includes(String(options.visibility || '').toLowerCase())
    ? String(options.visibility).toLowerCase() : 'friends';
  const audienceUserIds = await validateStoryAudience(user.id, visibility, options.audienceUserIds);
  const storyId = crypto.randomUUID();
  const safeName = String(file.name || 'story-media').replace(/[^a-zA-Z0-9._-]/g, '_');
  const path = `${user.id}/stories/${crypto.randomUUID()}-${safeName}`;
  const upload = await supabase.storage.from('facehub-media').upload(path, file, {
    contentType: file.type || 'application/octet-stream', upsert: false
  });
  if (upload.error) throw new Error(`Story media upload failed: ${upload.error.message}`);
  const { error } = await supabase.from('stories').insert({
    id: storyId, user_id: user.id, media_path: path, caption: String(caption || '').trim(),
    media_type: file.type.startsWith('video/') ? 'video' : 'image',
    visibility,
    expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
  });
  if (error) {
    await supabase.storage.from('facehub-media').remove([path]);
    throw new Error(`Story record could not be saved: ${error.message}`);
  }
  try {
    await saveStoryAudience(storyId, audienceUserIds);
  } catch (error) {
    await supabase.storage.from('facehub-media').remove([path]);
    throw error;
  }
  return { id: storyId, media_path: path };
}


export async function createTextStory({ text, background, visibility = 'friends', audienceUserIds = [] } = {}) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) throw new Error('Sign in before posting a story.');

  const content = String(text || '').trim();
  if (!content || content.length > 240) throw new Error('Text stories must contain 1–240 characters.');
  const allowedBackgrounds = [
    'linear-gradient(135deg,#1877f2,#6d28d9)',
    'linear-gradient(135deg,#ec4899,#7c3aed)',
    'linear-gradient(135deg,#f97316,#dc2626)',
    'linear-gradient(135deg,#059669,#0f766e)',
    'linear-gradient(135deg,#111827,#475569)',
    'linear-gradient(135deg,#f59e0b,#ea580c)'
  ];
  const safeBackground = allowedBackgrounds.includes(background) ? background : allowedBackgrounds[0];
  const safeVisibility = ['public', 'friends', 'custom'].includes(String(visibility).toLowerCase())
    ? String(visibility).toLowerCase() : 'friends';
  const audience = await validateStoryAudience(user.id, safeVisibility, audienceUserIds);
  const storyId = crypto.randomUUID();
  const { error } = await supabase.from('stories').insert({
    id: storyId,
    user_id: user.id,
    media_path: null,
    media_type: 'text',
    text_content: content,
    background: safeBackground,
    visibility: safeVisibility,
    expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
  });
  if (error) throw new Error(`Text Story could not be saved: ${error.message}`);
  await saveStoryAudience(storyId, audience);
  return true;
}

export async function reactToStory(storyId, emoji) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!userData.user) throw new Error('Sign in before reacting.');
  if (!storyId || !['❤️','😂','😮','😢','🔥','👏'].includes(emoji)) throw new Error('Invalid story reaction.');
  const { error } = await supabase.from('story_reactions').upsert(
    { story_id: storyId, user_id: userData.user.id, emoji }, { onConflict: 'story_id,user_id' }
  );
  if (error) throw error;
}

export async function replyToStory(storyId, body) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!userData.user) throw new Error('Sign in before replying.');
  const message = String(body || '').trim();
  if (!storyId || !message || message.length > 1000) throw new Error('Enter a reply of 1–1000 characters.');
  const { data, error } = await supabase.from('story_replies').insert({
    story_id: storyId, user_id: userData.user.id, body: message
  }).select().single();
  if (error) throw error;
  return data;
}

export async function recordStoryView(storyId) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!userData.user) throw new Error('Sign in before viewing stories.');
  const { error } = await supabase.from('story_views').upsert(
    { story_id: storyId, viewer_id: userData.user.id }, { onConflict: 'story_id,viewer_id' }
  );
  if (error) throw error;
}

export async function archiveStory(storyId) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user || !storyId) throw new Error('Sign in and select a story to archive.');
  const { data, error } = await supabase.from('stories').update({ archived_at: new Date().toISOString() })
    .eq('id', storyId).eq('user_id', user.id).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('Story not found or you do not own it.');
}

export async function loadStoryEngagement(storyId) {
  if (!storyId) throw new Error('Story ID is missing.');
  const [reactions, replies, views] = await Promise.all([
    supabase.from('story_reactions').select('user_id,emoji,created_at').eq('story_id', storyId),
    supabase.from('story_replies').select('id,user_id,body,created_at').eq('story_id', storyId).order('created_at', { ascending: true }),
    supabase.from('story_views').select('viewer_id,viewed_at').eq('story_id', storyId).order('viewed_at', { ascending: false })
  ]);
  for (const result of [reactions, replies, views]) if (result.error) throw result.error;
  const ids = [...new Set([
    ...(reactions.data || []).map(row => row.user_id),
    ...(replies.data || []).map(row => row.user_id),
    ...(views.data || []).map(row => row.viewer_id)
  ])];
  const byId = await loadOptionalProfiles(ids, 'Story engagement', 'id, display_name, username, avatar_url');
  const personName = id => {
    const profile = byId.get(id);
    return profile?.display_name?.trim() || profile?.username?.trim() || 'Unknown user';
  };
  return {
    reactions: (reactions.data || []).map(row => ({ ...row, name: personName(row.user_id) })),
    replies: (replies.data || []).map(row => ({ ...row, name: personName(row.user_id) })),
    views: (views.data || []).map(row => ({ ...row, name: personName(row.viewer_id) }))
  };
}

export async function loadStoryArchive({ cursor = null, pageSize = 50 } = {}) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) throw new Error('Sign in to view your story archive.');
  const size = Number.isSafeInteger(pageSize) ? Math.min(100, Math.max(1, pageSize)) : 50;
  // The owner archive includes explicitly archived Stories and Stories whose
  // 24-hour active period has ended. Expiry changes visibility, never retention.
  // A keyset cursor prevents inserts between requests from shifting later pages.
  // Freeze the archive eligibility boundary for the entire pagination walk.
  // Otherwise a Story expiring between page requests can enter the result set
  // after page one and be skipped by the already-advanced keyset cursor.
  const archiveCutoff = cursor == null
    ? new Date().toISOString()
    : (typeof cursor.archiveCutoff === 'string' ? cursor.archiveCutoff : '');
  const cutoffDate = new Date(archiveCutoff);
  if (!archiveCutoff || !Number.isFinite(cutoffDate.getTime()) ||
      cutoffDate.toISOString() !== archiveCutoff) {
    throw new Error('Invalid Story Archive pagination snapshot.');
  }
  let query = supabase.from('stories')
    .select('id,user_id,media_path,media_type,text_content,background,caption,caption_x,caption_y,created_at,expires_at,archived_at')
    .eq('user_id', user.id);
  const archiveFilter = `archived_at.not.is.null,expires_at.lte.${archiveCutoff}`;
  if (cursor == null) {
    query = query.or(archiveFilter);
  } else {
    const cursorTime = typeof cursor.createdAt === 'string' ? new Date(cursor.createdAt) : null;
    const cursorId = typeof cursor.id === 'string' ? cursor.id : '';
    if (!cursorTime || !Number.isFinite(cursorTime.getTime()) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cursorId)) {
      throw new Error('Invalid Story Archive pagination cursor.');
    }
    const timestamp = cursorTime.toISOString();
    // Keep the archive predicate and keyset predicate in one PostgREST filter.
    // Two separate .or() calls can overwrite one another in the client builder.
    query = query.or(`and(or(${archiveFilter}),or(created_at.lt.${timestamp},and(created_at.eq.${timestamp},id.lt.${cursorId})))`);
  }
  const { data: page, error } = await query
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(size + 1);
  if (error) throw error;
  const hasMore = (page || []).length > size;
  const stories = (page || []).slice(0, size);
  if (!stories.length) return { stories: [], hasMore: false, nextCursor: cursor };
  const archiveProfiles = await loadOptionalProfiles([user.id], 'Story archive owner');
  const profile = archiveProfiles.get(user.id) || null;
  const mapped = await Promise.all(stories.map(async story => {
    let mediaUrl = null;
    if (story.media_path) {
      try {
        const { data: signed, error: signedError } = await supabase.storage.from('facehub-media').createSignedUrl(story.media_path, 3600);
        if (signedError) throw signedError;
        mediaUrl = signed?.signedUrl || null;
      } catch (mediaError) {
        console.warn('[FaceHUB] Archived Story attachment URL unavailable:', mediaError?.message || mediaError);
      }
    }
    return {
      id: story.id, userId: story.user_id, author: profile?.display_name || 'You', avatar: profile?.avatar_url || '',
      createdAt: new Date(story.created_at).getTime(), expiresAt: new Date(story.expires_at).getTime(),
      archivedAt: story.archived_at || story.expires_at, text: story.text_content || '', background: story.background || '',
      caption: story.caption || '', captionX: story.caption_x ?? 50, captionY: story.caption_y ?? 82,
      media: story.media_type === 'text' ? { type: 'text' } : story.media_path
        ? { type: story.media_type, url: mediaUrl, storagePath: story.media_path } : null,
      isRemote: true
    };
  }));
  const last = stories[stories.length - 1];
  return {
    stories: mapped,
    hasMore,
    nextCursor: hasMore
      ? { createdAt: last.created_at, id: last.id, archiveCutoff }
      : null
  };
}

export async function loadNotifications(limit = 30) {
  const { data, error } = await supabase.from('notifications')
    .select('id, actor_id, kind, entity_type, entity_id, body, read_at, created_at')
    .order('created_at', { ascending: false }).limit(limit);
  if (error) throw error;
  const actorIds = [...new Set((data || []).map(item => item.actor_id).filter(Boolean))];
  const byId = await loadOptionalProfiles(actorIds, 'Notification actor');
  return (data || []).map(item => ({
    ...item, actor: byId.get(item.actor_id)?.display_name || 'FaceHUB',
    read: !!item.read_at, time: new Date(item.created_at).toLocaleString()
  }));
}

export function watchNotifications(recipientId, onNotifications) {
  if (!recipientId || typeof onNotifications !== 'function') return () => {};
  let active = true;
  let refreshGeneration = 0;

  const refresh = async () => {
    const generation = ++refreshGeneration;
    try {
      // A delayed Realtime callback from a previous account must never publish
      // that account's notification state into the current UI.
      const { data: authData, error: authError } = await supabase.auth.getUser();
      if (authError) throw authError;
      if (!authData.user || authData.user.id !== recipientId) return;
      const notifications = await loadNotifications();
      // The account may change while the notification query is in flight.
      // Recheck identity after the read before publishing data to the UI.
      const { data: latestAuthData, error: latestAuthError } = await supabase.auth.getUser();
      if (latestAuthError) throw latestAuthError;
      if (!active || generation !== refreshGeneration ||
          !latestAuthData.user || latestAuthData.user.id !== recipientId) return;
      onNotifications(notifications);
    } catch (error) {
      if (active) console.warn('[FaceHUB] Could not refresh notifications:', error.message || error);
    }
  };

  const channel = supabase.channel('facehub:notifications:' + recipientId)
    .on('postgres_changes', {
      event: 'INSERT',
      schema: 'public',
      table: 'notifications',
      filter: 'recipient_id=eq.' + recipientId
    }, () => { refresh(); })
    .on('postgres_changes', {
      event: 'UPDATE',
      schema: 'public',
      table: 'notifications',
      filter: 'recipient_id=eq.' + recipientId
    }, () => { refresh(); })
    .subscribe(status => {
      if (status === 'SUBSCRIBED') refresh();
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        console.warn('[FaceHUB] Notifications channel status:', status);
      }
    });

  return () => {
    active = false;
    refreshGeneration++;
    supabase.removeChannel(channel).catch(error => {
      console.warn('[FaceHUB] Could not close notifications channel:', error.message || error);
    });
  };
}

export async function markNotificationsRead(ids = null) {
  let query = supabase.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null);
  if (ids?.length) query = query.in('id', ids);
  const { error } = await query;
  if (error) throw error;
}

export async function createConversation(memberIds, title = '') {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) throw new Error('Sign in before starting a conversation.');

  const requestedIds = Array.isArray(memberIds) ? memberIds : [];
  const ids = [...new Set(requestedIds.filter(id => typeof id === 'string' && id && id !== user.id))];
  if (!ids.length) throw new Error('Choose at least one other person to message.');

  // The RPC inserts the conversation and every initial membership in one
  // database transaction. A failed member insert cannot leave an orphan row.
  const { data: conversationId, error: createError } = await supabase.rpc(
    'create_messenger_conversation',
    { p_member_ids: ids, p_title: title || null }
  );
  if (createError) throw createError;
  if (!conversationId) throw new Error('The conversation could not be created.');

  const { data: conversation, error: readError } = await supabase.from('conversations')
    .select('id, kind, title, created_at')
    .eq('id', conversationId).single();
  if (readError) throw readError;
  return conversation;
}

export async function loadConversations() {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) return [];
  const { data: ownMemberships, error } = await supabase.from('conversation_members')
    .select('conversation_id').eq('user_id', user.id);
  if (error) throw error;
  const ids = (ownMemberships || []).map(row => row.conversation_id);
  if (!ids.length) return [];
  const [{ data: conversations, error: conversationsError }, { data: memberships, error: membershipsError }] = await Promise.all([
    supabase.from('conversations').select('id, kind, title, created_at').in('id', ids).order('created_at', { ascending: false }),
    supabase.from('conversation_members').select('conversation_id, user_id').in('conversation_id', ids)
  ]);
  if (conversationsError) throw conversationsError;
  if (membershipsError) throw membershipsError;
  const userIds = [...new Set((memberships || []).map(row => row.user_id))];
  // Membership is authoritative; names and avatars are optional decorations.
  const byId = await loadOptionalProfiles(userIds, 'Messenger member');
  const { data: inboxSummary, error: summaryError } = await supabase.rpc('get_messenger_inbox_summary');
  if (summaryError) console.warn('[FaceHUB] Messenger unread summary unavailable:', summaryError.message);
  const summaryById = new Map((inboxSummary || []).map(row => [row.conversation_id, row]));
  return (conversations || []).map(conversation => {
    const summary = summaryById.get(conversation.id) || {};
    return {
      ...conversation,
      // Membership IDs are authoritative. A missing/deleted profile row must
      // not erase a participant from the chat model (or disable direct-chat
      // actions such as opening the peer profile or starting a call).
      members: (memberships || []).filter(row => row.conversation_id === conversation.id)
        .map(row => byId.get(row.user_id) || {
          id: row.user_id, display_name: 'FaceHUB member', avatar_url: null
        }),
      unread_count: Number(summary.unread_count || 0),
      last_message: summary.last_message_at ? {
        body: summary.last_message_body || '',
        media_type: summary.last_message_media_type || null,
        created_at: summary.last_message_at,
        sender_id: summary.last_sender_id || null
      } : null
    };
  });
}

export async function markMessengerConversationRead(conversationId) {
  if (!conversationId) return;
  const { error } = await supabase.rpc('mark_messenger_conversation_read', { p_conversation_id: conversationId });
  if (error) throw error;
}

export async function getConversationCallTarget(conversationId) {
  if (!conversationId) return null;
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  const userId = authData.user?.id;
  if (!userId) throw new Error('Sign in before calling.');
  const { data: members, error } = await supabase.from('conversation_members')
    .select('user_id').eq('conversation_id', conversationId);
  if (error) throw error;
  const uniqueIds = [...new Set((members || []).map(row => row.user_id).filter(Boolean))];
  if (uniqueIds.length !== 2 || !uniqueIds.includes(userId)) return null;
  return uniqueIds.find(id => id !== userId) || null;
}

export async function getConversation(conversationId) {
  const id = String(conversationId || '').trim();
  if (!id) return null;
  // Reuse the membership-filtered inbox query; never bypass conversation RLS.
  const conversations = await loadConversations();
  return conversations.find(conversation => conversation.id === id) || null;
}

function isSemiannualMemoryDate(createdAt, now = new Date()) {
  const created = new Date(createdAt);
  if (!Number.isFinite(created.getTime())) return false;
  const monthDelta = (now.getFullYear() - created.getFullYear()) * 12
    + (now.getMonth() - created.getMonth());
  if (monthDelta < 6 || monthDelta % 6 !== 0) return false;
  const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return now.getDate() === Math.min(created.getDate(), lastDay);
}

function formatMemoryAge(months) {
  const years = Math.floor(months / 12);
  const remainder = months % 12;
  if (years && remainder) return years + (years === 1 ? ' year, ' : ' years, ') + remainder + ' months ago';
  if (years) return years + (years === 1 ? ' year ago' : ' years ago');
  return months + ' months ago';
}

// Return only the signed-in user's own posts on a six-month anniversary.
// This keeps resurfacing private memories private and excludes other users'
// posts even if they were once visible in the feed.
export async function loadMemories({ limit = 500 } = {}) {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  const user = authData.user;
  if (!user) return [];
  const now = new Date();
  const { data: posts, error } = await supabase.from('posts')
    .select('id, author_id, body, visibility, created_at, post_media(id, storage_path, media_type, mime_type, position), post_reactions(user_id, reaction), comments(id)')
    .eq('author_id', user.id)
    .order('created_at', { ascending: false })
    .limit(Math.max(1, Math.min(Number(limit) || 500, 500)));
  if (error) throw error;
  const memoryProfiles = await loadOptionalProfiles([user.id], 'Memory owner');
  const profile = memoryProfiles.get(user.id) || null;
  const memories = [];
  for (const post of posts || []) {
    if (!isSemiannualMemoryDate(post.created_at, now)) continue;
    const created = new Date(post.created_at);
    const months = (now.getFullYear() - created.getFullYear()) * 12
      + (now.getMonth() - created.getMonth());
    const firstMedia = (post.post_media || []).slice().sort((a, b) => a.position - b.position)[0];
    let media = null;
    if (firstMedia) {
      let url = null;
      try {
        const { data: signed, error: signedError } = await supabase.storage
          .from('facehub-media').createSignedUrl(firstMedia.storage_path, 3600);
        if (signedError) throw signedError;
        url = signed?.signedUrl || null;
      } catch (mediaError) {
        console.warn('[FaceHUB] Memory attachment URL unavailable:', mediaError?.message || mediaError);
      }
      media = { type: firstMedia.media_type, url, storagePath: firstMedia.storage_path };
    }
    memories.push({
      id: post.id, createdAt: post.created_at,
      author: profile?.display_name || 'You', avatar: profile?.avatar_url || '',
      time: new Date(post.created_at).toLocaleString(), text: post.body, media,
      likes: (post.post_reactions || []).length,
      liked: (post.post_reactions || []).some(reaction => reaction.user_id === user.id),
      shares: 0, reposts: 0, bookmarked: false, isOwn: true, authorId: user.id,
      comments: post.comments || [], visibility: post.visibility,
      memoryAgeMonths: months, memoryAgeLabel: formatMemoryAge(months)
    });
  }
  return memories;
}

export async function loadMessages(conversationId, limit = 100, before = null) {
  const { data: currentUserData, error: currentUserError } = await supabase.auth.getUser();
  if (currentUserError) throw currentUserError;
  const currentUserId = currentUserData.user?.id;
  if (!currentUserId) throw new Error('Sign in to view Messenger messages.');

  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 200));
  // Fetch the newest page first so long-running conversations do not appear
  // empty merely because their oldest 100 messages were loaded. Reverse the
  // selected page for chronological bubble rendering.
  // Use a composite (created_at, id) cursor. Timestamp-only pagination can
  // skip messages when multiple rows share the same timestamp at a page edge.
  const cursorTime = before && typeof before === 'object' ? before.created_at : null;
  const cursorId = before && typeof before === 'object' ? before.id : null;
  const validBefore = cursorTime && Number.isFinite(Date.parse(cursorTime))
    ? new Date(cursorTime).toISOString() : null;
  const validCursorId = typeof cursorId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cursorId);
  let historyQuery = supabase.from('messages')
    .select('id, conversation_id, sender_id, body, media_path, media_type, shared_item, created_at')
    .eq('conversation_id', conversationId);
  if (before && (!validBefore || !validCursorId)) {
    throw new Error('The message history cursor is invalid.');
  }
  if (validBefore && validCursorId) {
    historyQuery = historyQuery.or(
      'created_at.lt.' + validBefore + ',and(created_at.eq.' + validBefore + ',id.lt.' + validCursorId + ')'
    );
  }
  const { data: newestMessages, error } = await historyQuery
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(safeLimit);
  if (error) throw error;
  const messages = toChronologicalMessengerMessages(newestMessages || []);
  const ids = [...new Set(messages.map(message => message.sender_id))];
  const { data: profiles, error: profilesError } = ids.length
    ? await supabase.from('profiles').select('id, display_name, avatar_url').in('id', ids)
    : { data: [], error: null };
  if (profilesError) console.warn('[FaceHUB] Messenger sender labels unavailable:', profilesError.message);
  const byId = new Map((profiles || []).map(profile => [profile.id, profile]));

  return await Promise.all(messages.map(async message => {
    let mediaUrl = null;
    if (message.media_path) {
      try {
        const { data: signed, error: signedError } = await supabase.storage
          .from('facehub-media').createSignedUrl(message.media_path, 3600);
        if (signedError) throw signedError;
        mediaUrl = signed?.signedUrl || null;
      } catch (mediaError) {
        // A broken/expired attachment must not hide the text or the rest of
        // the conversation. The UI can offer a retry using the durable path.
        console.warn('[FaceHUB] Messenger attachment URL unavailable:', mediaError?.message || mediaError);
      }
    }
    return toMessengerMessageView(message, {
      profile: byId.get(message.sender_id),
      currentUserId,
      mediaUrl
    });
  }));
}

export async function loadCallHistory(conversationId, limit = 100) {
  if (!conversationId) return [];
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!userData.user) return [];
  const { data, error } = await supabase.from('call_sessions')
    .select('id, conversation_id, caller_id, callee_id, call_type, status, created_at, answered_at, ended_at')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: true })
    .limit(limit);
  if (error) throw error;
  return (data || []).map(call => {
    const start = call.answered_at ? new Date(call.answered_at).getTime() : 0;
    const end = call.ended_at ? new Date(call.ended_at).getTime() : 0;
    return {
      ...call,
      from: call.caller_id === userData.user.id ? 'me' : 'them',
      durationSeconds: start && end > start ? Math.floor((end - start) / 1000) : 0
    };
  });
}

export function watchConversationCalls(conversationId, onCalls) {
  if (!conversationId || typeof onCalls !== 'function') return () => {};
  let active = true;
  let generation = 0;
  const refresh = async () => {
    const current = ++generation;
    try {
      const calls = await loadCallHistory(conversationId);
      if (active && current === generation) onCalls(calls);
    } catch (error) {
      if (active) console.warn('[FaceHUB] Could not refresh Messenger call history:', error.message || error);
    }
  };
  const channel = supabase.channel('facehub:conversation-calls:' + conversationId)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'call_sessions', filter: 'conversation_id=eq.' + conversationId }, refresh)
    .subscribe(status => {
      if (status === 'SUBSCRIBED') refresh();
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        console.warn('[FaceHUB] Messenger call-history channel status:', status);
      }
    });
  return () => {
    active = false;
    generation++;
    supabase.removeChannel(channel).catch(error => console.warn('[FaceHUB] Could not close call-history channel:', error.message || error));
  };
}

// Realtime channels can enter terminal error states after network changes or
// token refreshes. Recreate failed Messenger channels with bounded backoff;
// callers still reload authoritative rows through their normal RLS-protected queries.
function createResilientMessengerChannel(channelName, configure, onSubscribed, onStatusError) {
  let active = true;
  let channel = null;
  let retryTimer = null;
  let retryAttempt = 0;

  const connect = () => {
    if (!active) return;
    const nextChannel = supabase.channel(channelName);
    channel = nextChannel;
    configure(nextChannel);
    nextChannel.subscribe(status => {
      if (!active || channel !== nextChannel) return;
      if (status === 'SUBSCRIBED') {
        retryAttempt = 0;
        onSubscribed();
        return;
      }
      if (status !== 'CHANNEL_ERROR' && status !== 'TIMED_OUT' && status !== 'CLOSED') return;
      onStatusError(status);
      if (retryTimer !== null) return;
      const delay = Math.min(30000, 1000 * (2 ** retryAttempt));
      retryAttempt = Math.min(retryAttempt + 1, 5);
      retryTimer = setTimeout(async () => {
        retryTimer = null;
        if (!active || channel !== nextChannel) return;
        channel = null;
        try {
          await supabase.removeChannel(nextChannel);
        } catch (error) {
          console.warn('[FaceHUB] Could not remove failed Messenger channel:', error.message || error);
        }
        if (active) connect();
      }, delay);
    });
  };

  connect();
  return () => {
    active = false;
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
    const current = channel;
    channel = null;
    if (current) {
      supabase.removeChannel(current).catch(error => {
        console.warn('[FaceHUB] Could not close Messenger channel:', error.message || error);
      });
    }
  };
}

export function watchConversationMessages(conversationId, onMessages) {
  if (!conversationId || typeof onMessages !== 'function') return () => {};
  let active = true;
  let refreshGeneration = 0;
  // Bind this watcher to the account that opened the conversation. A late
  // Realtime event must not publish data after an account switch.
  const watcherUserIdPromise = supabase.auth.getSession().then(({ data, error }) => {
    if (error) throw error;
    return data.session?.user?.id || null;
  });

  const refresh = async () => {
    const generation = ++refreshGeneration;
    try {
      const watcherUserId = await watcherUserIdPromise;
      if (!active || !watcherUserId) return;
      const { data: beforeData, error: beforeError } = await supabase.auth.getSession();
      if (beforeError) throw beforeError;
      if (beforeData.session?.user?.id !== watcherUserId) return;

      const messages = await loadMessages(conversationId);
      const { data: afterData, error: afterError } = await supabase.auth.getSession();
      if (afterError) throw afterError;
      if (active && generation === refreshGeneration &&
          afterData.session?.user?.id === watcherUserId) onMessages(messages);
    } catch (error) {
      if (active) console.warn('[FaceHUB] Could not refresh Messenger messages:', error.message || error);
    }
  };

  const stopChannel = createResilientMessengerChannel(
    'facehub:conversation-messages:' + conversationId,
    channel => {
      // DELETE events cannot be filtered by conversation_id in Postgres Changes.
      // Reconcile through loadMessages(), whose SELECT is membership-protected by RLS.
      channel
        .on('postgres_changes', {
          event: 'INSERT', schema: 'public', table: 'messages',
          filter: 'conversation_id=eq.' + conversationId
        }, refresh)
        .on('postgres_changes', {
          event: 'UPDATE', schema: 'public', table: 'messages',
          filter: 'conversation_id=eq.' + conversationId
        }, refresh)
        .on('postgres_changes', {
          event: 'DELETE', schema: 'public', table: 'messages'
        }, refresh);
    },
    refresh,
    status => console.warn('[FaceHUB] Messenger message channel status:', status)
  );

  return () => {
    active = false;
    refreshGeneration++;
    stopChannel();
  };
}

// Keep the Messenger inbox live even when the recipient has not opened a thread.
// Event payloads are wake-up signals only; conversation data is reloaded through RLS.
export function watchMessengerInbox(userId, onConversations) {
  if (!userId || typeof onConversations !== 'function') return () => {};
  let active = true;
  let refreshGeneration = 0;
  let timer = null;

  const refresh = () => {
    if (!active) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      timer = null;
      const generation = ++refreshGeneration;
      try {
        const { data: authData, error: authError } = await supabase.auth.getUser();
        if (authError) throw authError;
        if (!authData.user || authData.user.id !== userId) return;
        const conversations = await loadConversations();
        if (active && generation === refreshGeneration) await onConversations(conversations);
      } catch (error) {
        if (active) console.warn('[FaceHUB] Could not refresh Messenger inbox:', error.message || error);
      }
    }, 180);
  };

  const stopChannel = createResilientMessengerChannel(
    'facehub:messenger-inbox:' + userId,
    channel => {
      channel
        .on('postgres_changes', {
          event: 'INSERT', schema: 'public', table: 'conversation_members',
          filter: 'user_id=eq.' + userId
        }, refresh)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, refresh)
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' }, refresh);
    },
    refresh,
    status => console.warn('[FaceHUB] Messenger inbox channel status:', status)
  );

  return () => {
    active = false;
    refreshGeneration++;
    if (timer) clearTimeout(timer);
    timer = null;
    stopChannel();
  };
}

async function awardAffinitySafely(friendId, eventType, sourceId) {
  if (!friendId || !sourceId) return;
  try {
    const { error } = await supabase.rpc('add_affinity_points', {
      p_friend_id: friendId, p_event_type: eventType, p_source_id: sourceId
    });
    if (error) throw error;
  } catch (error) {
    // The social action must succeed even if the optional Affinity award is unavailable.
    console.warn('[FaceHUB] Affinity award deferred:', error.message || error);
  }
}

export async function sendMessage(conversationId, body = '', file = null, sharedItem = null) {
  if (typeof conversationId !== 'string' || !conversationId.trim()) {
    throw new Error('Choose a conversation before sending a message.');
  }

  const messageBody = String(body ?? '').trim();
  let mediaType = null;
  if (file) {
    // Keep this allowlist aligned with the facehub-media bucket configuration.
    const mimeType = String(file.type || '').toLowerCase();
    const allowedImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);
    const allowedVideoTypes = new Set(['video/mp4', 'video/webm', 'video/quicktime']);
    if (allowedImageTypes.has(mimeType)) mediaType = 'image';
    else if (allowedVideoTypes.has(mimeType)) mediaType = 'video';
    else throw new Error('Choose a JPG, PNG, WebP, AVIF, MP4, WebM, or MOV file.');

    if (typeof file.name !== 'string' || !file.name.trim()) {
      throw new Error('The selected attachment has no valid filename.');
    }
    if (!Number.isFinite(file.size) || file.size <= 0 || file.size > 100 * 1024 * 1024) {
      throw new Error('Messenger attachments must be between 1 byte and 100 MB.');
    }
  }
  if (!messageBody && !file && !sharedItem) {
    throw new Error('Write a message, attach media, or share an item.');
  }
  if (sharedItem !== null) {
    if (!sharedItem || typeof sharedItem !== 'object' || !['post','note'].includes(sharedItem.type)) {
      throw new Error('The shared item is invalid.');
    }
    const cleanText = String(sharedItem.text || '').trim();
    const cleanAuthor = String(sharedItem.author || '').trim();
    const cleanId = String(sharedItem.id || '').trim();
    if (!cleanText || cleanText.length > 3000 || !cleanAuthor || cleanAuthor.length > 120 ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cleanId)) {
      throw new Error('The shared item details are incomplete or invalid.');
    }
    sharedItem = { type: sharedItem.type, id: cleanId, author: cleanAuthor, text: cleanText };
  }

  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) throw new Error('Sign in before sending messages.');

  let mediaPath = null;
  if (file) {
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    mediaPath = `${user.id}/messages/${conversationId}/${crypto.randomUUID()}-${safeName}`;
    const upload = await supabase.storage.from('facehub-media').upload(mediaPath, file, {
      contentType: String(file.type).toLowerCase(), upsert: false
    });
    if (upload.error) throw upload.error;
  }

  const { data, error } = await supabase.from('messages').insert({
    conversation_id: conversationId, sender_id: user.id,
    body: messageBody || (sharedItem ? (sharedItem.type === 'note' ? 'Shared a note' : 'Shared a post') : ''),
    media_path: mediaPath, media_type: mediaType, shared_item: sharedItem
  }).select().single();
  if (error) {
    if (mediaPath) {
      const cleanup = await supabase.storage.from('facehub-media').remove([mediaPath]);
      if (cleanup.error) {
        console.warn('[FaceHUB] Failed to clean up an unsent Messenger attachment:', cleanup.error.message);
      }
    }
    throw error;
  }
  // Award only in a one-to-one conversation; group messages do not have a
  // single unambiguous friend recipient for Affinity.
  const { data: members, error: membersError } = await supabase
    .from('conversation_members').select('user_id')
    .eq('conversation_id', conversationId).neq('user_id', user.id).limit(2);
  if (membersError) {
    console.warn('[FaceHUB] Could not resolve direct-message recipient for Affinity:', membersError.message);
  } else if ((members || []).length === 1) {
    await awardAffinitySafely(members[0].user_id, 'message', data.id);
  }
  return data;
}


export async function deleteMessage(messageId) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const userId = userData.user?.id;
  if (!userId) throw new Error('Sign in before deleting messages.');
  const { data, error } = await supabase.from('messages')
    .delete().eq('id', messageId).eq('sender_id', userId).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('Message not found or you do not have permission to delete it.');
}

export async function toggleBookmark(postId) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const userId = userData.user?.id;
  if (!userId) throw new Error('Sign in before saving posts.');
  const { data: existing, error } = await supabase.from('bookmarks')
    .select('post_id').eq('post_id', postId).eq('user_id', userId).maybeSingle();
  if (error) throw error;
  if (existing) {
    const removed = await supabase.from('bookmarks').delete().eq('post_id', postId).eq('user_id', userId);
    if (removed.error) throw removed.error;
    return false;
  }
  const inserted = await supabase.from('bookmarks').insert({ post_id: postId, user_id: userId });
  if (inserted.error) throw inserted.error;
  return true;
}

export async function deletePost(postId) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) throw new Error('Sign in before deleting a post.');
  if (!postId) throw new Error('Post ID is missing.');

  const { data: post, error: findError } = await supabase.from('posts')
    .select('id').eq('id', postId).eq('author_id', user.id).maybeSingle();
  if (findError) throw findError;
  if (!post) throw new Error('Post not found or you do not own it.');

  const { data: media, error: mediaError } = await supabase.from('post_media')
    .select('storage_path').eq('post_id', post.id).eq('owner_id', user.id);
  if (mediaError) throw mediaError;

  const { data: deletedPost, error: deleteError } = await supabase.from('posts').delete()
    .eq('id', post.id).eq('author_id', user.id).select('id').maybeSingle();
  if (deleteError) throw deleteError;
  if (!deletedPost) throw new Error('Post was not deleted because ownership could not be confirmed.');

  const paths = (media || []).map(item => item.storage_path).filter(Boolean);
  if (paths.length) {
    const { error: storageError } = await supabase.storage.from('facehub-media').remove(paths);
    if (storageError) console.warn('[FaceHUB] Post deleted but media cleanup failed:', storageError.message);
  }
  return true;
}

export async function updateProfile(fields) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) throw new Error('Sign in before editing your profile.');
  const allowed = ['display_name','username','bio','avatar_url','cover_url','location','website','work','education','hometown','relationship','status_note'];
  const patch = Object.fromEntries(Object.entries(fields).filter(([key]) => allowed.includes(key)));
  const { data, error } = await supabase.from('profiles').update(patch)
    .eq('id', user.id).select().single();
  if (error) throw error;
  return data;
}

export async function uploadProfileImage(file, kind = 'avatar') {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) throw new Error('Sign in before uploading profile images.');
  const isCover = kind === 'cover';
  const imageType = String(file.type || '').startsWith('image/');
  const videoType = ['video/mp4', 'video/webm', 'video/quicktime'].includes(String(file.type || '').toLowerCase());
  if (!imageType && !(isCover && videoType)) {
    throw new Error(isCover ? 'Choose an image or MP4, WebM, or MOV video for your cover.' : 'Choose an image file for your profile photo.');
  }
  const maxBytes = isCover && videoType ? 100 * 1024 * 1024 : 10 * 1024 * 1024;
  if (!Number.isFinite(file.size) || file.size <= 0 || file.size > maxBytes) {
    throw new Error(isCover && videoType ? 'Video covers must be 100 MB or smaller.' : 'Profile images must be 10 MB or smaller.');
  }
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const path = `${user.id}/profile/${kind}-${crypto.randomUUID()}-${safeName}`;
  const { error } = await supabase.storage.from('facehub-avatars').upload(path, file, {
    contentType: file.type, upsert: false
  });
  if (error) throw error;
  const { data } = supabase.storage.from('facehub-avatars').getPublicUrl(path);
  const field = kind === 'cover' ? 'cover_url' : 'avatar_url';
  return await updateProfile({ [field]: data.publicUrl });
}


async function currentFaceHubUser() {
  const { data, error } = await supabase.auth.getUser();
  if (error) throw error;
  if (!data.user) throw new Error('Sign in to use Pages and Channels.');
  return data.user;
}

async function uploadSocialMedia(user, scope, parentId, file) {
  if (!file) return { path: null, type: null };
  if (!file.type.startsWith('image/') && !file.type.startsWith('video/')) {
    throw new Error('Choose an image or video file.');
  }
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const path = `${user.id}/${scope}/${parentId}/${crypto.randomUUID()}-${safeName}`;
  const { error } = await supabase.storage.from('facehub-media').upload(path, file, {
    contentType: file.type, upsert: false
  });
  if (error) throw error;
  return { path, type: file.type.startsWith('video/') ? 'video' : 'image' };
}

async function signedSocialMediaBatch(paths) {
  return createSignedMediaUrlMap(
    paths,
    (uniquePaths, expiresIn) =>
      supabase.storage.from('facehub-media').createSignedUrls(uniquePaths, expiresIn),
    error => console.warn('[FaceHUB] Batched Feed media signing failed:', error.message || error)
  );
}

// A media failure must not hide an otherwise readable Feed card.
async function signedSocialMediaForFeed(path) {
  return resolveFeedMediaUrl(
    path,
    signedSocialMedia,
    error => console.warn('[FaceHUB] Feed media URL signing failed; preserving card for retry:', error.message || error)
  );
}

async function signedSocialMedia(path) {
  if (!path) return null;
  const { data, error } = await supabase.storage.from('facehub-media').createSignedUrl(path, 3600);
  if (error) throw error;
  return data.signedUrl;
}

export async function refreshMediaUrl(path) {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  if (!authData.user) throw new Error('Sign in to view this media.');
  const safePath = String(path || '');
  if (!safePath || safePath.length > 1024 || safePath.includes('..') || safePath.startsWith('/')) {
    throw new Error('Invalid media reference.');
  }
  const { data, error } = await supabase.storage.from('facehub-media').createSignedUrl(safePath, 3600);
  if (error) throw error;
  return data.signedUrl;
}

export async function createPage(name, description = '', options = {}) {
  const user = await currentFaceHubUser();
  const cleanName = String(name || '').trim();
  if (cleanName.length < 2 || cleanName.length > 100) throw new Error('Page name must be 2–100 characters.');
  const category = String(options.category || 'Community').trim().slice(0, 60) || 'Community';
  const allowedCtas = ['Follow', 'Message', 'Learn More', 'Shop Now', 'Call Now'];
  const ctaType = allowedCtas.includes(options.ctaType) ? options.ctaType : 'Follow';
  const ctaLabel = String(options.ctaLabel || '').trim().slice(0, 40);
  const ctaUrl = String(options.ctaUrl || '').trim().slice(0, 500);
  if (ctaUrl && !/^(https:\/\/|tel:|mailto:)/i.test(ctaUrl)) {
    throw new Error('CTA link must start with https://, tel:, or mailto:.');
  }
  const requestKey = 'page:' + user.id + ':' + JSON.stringify([cleanName, String(description || '').trim(), category, ctaType, ctaLabel, ctaUrl]);
  return runSocialCreationOnce(requestKey, async () => {
    const { data: page, error } = await supabase.from('pages').insert({
      created_by: user.id, name: cleanName, description: String(description || '').trim(),
      category, cta_type: ctaType, cta_label: ctaLabel, cta_url: ctaUrl
    }).select('id').single();
    if (error) throw error;
    const member = await supabase.from('page_members').insert({ page_id: page.id, user_id: user.id, role: 'owner' });
    if (member.error) { await supabase.from('pages').delete().eq('id', page.id); throw member.error; }
    return page.id;
  });
}
async function loadPagePostRepostCounts(postIds) {
  if (!postIds?.length) return new Map();
  const { data, error } = await supabase.rpc('get_page_post_repost_counts', {
    p_post_ids: postIds
  });
  if (error) throw error;
  return new Map((data || []).map(row => [row.post_id, Number(row.repost_count || 0)]));
}

async function loadPageRepostCards(pageId) {
  const currentUser = await currentFaceHubUser();
  const { data: reposts, error: repostError } = await supabase.from('page_post_reposts')
    .select('id, source_post_id, user_id, caption, created_at')
    .eq('target_page_id', pageId).order('created_at', { ascending: false }).limit(50);
  if (repostError) throw repostError;
  if (!reposts?.length) return [];
  const sourceIds = [...new Set(reposts.map(row => row.source_post_id))];
  const userIds = [...new Set(reposts.map(row => row.user_id))];
  const [{ data: sources, error: sourcesError }, profileById] = await Promise.all([
    supabase.from('page_posts')
      .select('id, body, media_path, media_type, page:pages!inner(id, name)')
      .in('id', sourceIds),
    loadOptionalProfiles(userIds, 'Page repost author')
  ]);
  if (sourcesError) throw sourcesError;
  const sourceById = new Map((sources || []).map(row => [row.id, row]));
  return await Promise.all(reposts.map(async row => {
    const source = sourceById.get(row.source_post_id);
    if (!source) return null;
    return {
      id: row.id, createdAt: row.created_at, isRepost: true, originalPostId: source.id,
      reposterName: profileById.get(row.user_id)?.display_name || 'FaceHUB member',
      text: row.caption || '', originalPageName: source.page.name,
      originalText: source.body || '', time: new Date(row.created_at).toLocaleString(),
      media: source.media_path
        ? { type: source.media_type, url: await signedSocialMediaForFeed(source.media_path), storagePath: source.media_path }
        : null,
      reposts: 0, bookmarked: false, isOwn: row.user_id === currentUser.id
    };
  })).then(rows => rows.filter(Boolean));
}

export async function loadPageDashboard(pageId = null) {
  const user = await currentFaceHubUser();
  const { data: memberships, error: membershipsError } = await supabase.from('page_members').select('page_id, role').eq('user_id', user.id);
  if (membershipsError) throw membershipsError;
  const memberPageIds = (memberships || []).map(row => row.page_id);
  const memberRoleByPageId = new Map((memberships || []).map(row => [row.page_id, row.role]));
  const { data: pageRows, error: listError } = memberPageIds.length
    ? await supabase.from('pages').select('id, name').in('id', memberPageIds).order('created_at', { ascending: true })
    : { data: [], error: null };
  if (listError) throw listError;
  const ownedPages = (pageRows || []).map(page => ({ ...page, role: memberRoleByPageId.get(page.id) || '' }));
  const requestedPageId = pageId || (ownedPages || [])[0]?.id || '00000000-0000-0000-0000-000000000000';
  let { data: page, error } = await supabase.from('pages').select('id, created_by, name, description, category, cta_type, cta_label, cta_url, theme_color, follower_count, avatar_path, cover_path, created_at')
    .eq('id', requestedPageId).maybeSingle();
  if (error) throw error;
  if (!page) {
    return { id: null, ownedPages: ownedPages || [], name: '', bio: '', themeColor: '#1877F2', followers: 0, reach: [], roles: [], posts: [], isFollowing: false };
  }
  const [{ data: posts, error: postsError }, { data: membership, error: membershipError }, { data: followed, error: followedError }, { data: pageMembers, error: pageMembersError }] = await Promise.all([
    supabase.from('page_posts').select('id, body, media_path, media_type, pinned, created_at')
      .eq('page_id', page.id).order('created_at', { ascending: false }).limit(50),
    supabase.from('page_members').select('role').eq('page_id', page.id).eq('user_id', user.id).maybeSingle(),
    supabase.from('page_followers').select('page_id').eq('page_id', page.id).eq('user_id', user.id).maybeSingle(),
    supabase.from('page_members').select('user_id, role').eq('page_id', page.id)
  ]);
  if (postsError) throw postsError;
  if (membershipError) throw membershipError;
  if (followedError) throw followedError;
  if (pageMembersError) throw pageMembersError;
  if (!membership) throw new Error('You are not an admin of this Page.');
  const memberIds = [...new Set((pageMembers || []).map(row => row.user_id))];
  const memberProfileById = await loadOptionalProfiles(memberIds, 'Page member');
  const profileById = new Map([...memberProfileById].map(([id, profile]) => [id, profile.display_name]));
  const postIds = (posts || []).map(post => post.id);
  const { data: engagementRows, error: engagementError } = postIds.length
    ? await supabase.rpc('get_page_post_engagement_summary', { p_post_ids: postIds })
    : { data: [], error: null };
  if (engagementError) throw engagementError;
  const engagementByPostId = new Map((engagementRows || []).map(row => [row.post_id, row]));
  const repostCounts = await loadPagePostRepostCounts(postIds);
  const mappedPosts = await Promise.all((posts || []).map(async post => ({
    id: post.id, createdAt: post.created_at, text: post.body, pinned: post.pinned,
    reactionCount: Number(engagementByPostId.get(post.id)?.reaction_count || 0),
    myReaction: engagementByPostId.get(post.id)?.my_reaction || null,
    commentCount: Number(engagementByPostId.get(post.id)?.comment_count || 0),
    time: new Date(post.created_at).toLocaleString(), reposts: repostCounts.get(post.id) || 0, bookmarked: false,
    media: post.media_path ? {
      type: post.media_type, url: await signedSocialMediaForFeed(post.media_path), storagePath: post.media_path
    } : null
  })));
  const targetPageReposts = await loadPageRepostCards(page.id);
  return {
    id: page.id, createdBy: page.created_by, ownedPages: ownedPages || [], name: page.name, bio: page.description, category: page.category || 'Community', ctaType: page.cta_type || 'Follow', ctaLabel: page.cta_label || '', ctaUrl: page.cta_url || '', themeColor: page.theme_color,
    avatar: page.avatar_path ? await signedSocialMediaForFeed(page.avatar_path) : '', cover: page.cover_path ? await signedSocialMediaForFeed(page.cover_path) : '',
    followers: page.follower_count || 0, reach: [0,0,0,0,0,0,0],
    role: membership.role,
    roles: (pageMembers || []).map(member => ({
      userId: member.user_id,
      name: member.user_id === user.id ? (user.email || 'You') : (profileById.get(member.user_id) || 'FaceHUB member'),
      role: member.role
    })),
    posts: [...mappedPosts, ...targetPageReposts].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)), isFollowing: !!followed
  };
}

export async function searchPublicPages(searchText, limit = 20) {
  const user = await currentFaceHubUser();
  const term = String(searchText || '').trim().replace(/[,%()]/g, ' ');
  if (term.length < 2) return [];
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 30);
  const { data, error } = await supabase.from('pages')
    .select('id, name, description, theme_color, follower_count')
    .ilike('name', `%${term}%`)
    .order('follower_count', { ascending: false })
    .limit(safeLimit);
  if (error) throw error;
  const pageIds = (data || []).map(page => page.id);
  let followedIds = new Set();
  if (pageIds.length) {
    const { data: follows, error: followError } = await supabase.from('page_followers')
      .select('page_id').eq('user_id', user.id).in('page_id', pageIds);
    if (followError) throw followError;
    followedIds = new Set((follows || []).map(row => row.page_id));
  }
  return (data || []).map(page => ({
    id: page.id, name: page.name, description: page.description || '',
    themeColor: page.theme_color || '#1877F2',
    followers: Number(page.follower_count || 0),
    isFollowing: followedIds.has(page.id)
  }));
}

export async function loadFollowedPages(limit = 50) {
  const user = await currentFaceHubUser();
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const { data: follows, error: followsError } = await supabase.from('page_followers')
    .select('page_id, created_at').eq('user_id', user.id)
    .order('created_at', { ascending: false }).limit(safeLimit);
  if (followsError) throw followsError;
  const ids = (follows || []).map(row => row.page_id);
  if (!ids.length) return [];
  const { data: pages, error: pagesError } = await supabase.from('pages')
    .select('id, name, description, theme_color, follower_count').in('id', ids);
  if (pagesError) throw pagesError;
  const byId = new Map((pages || []).map(page => [page.id, page]));
  return ids.map(id => byId.get(id)).filter(Boolean).map(page => ({
    id: page.id, name: page.name, description: page.description || '',
    themeColor: page.theme_color || '#1877F2',
    followers: Number(page.follower_count || 0), isFollowing: true
  }));
}

export async function loadPublicPageById(pageId) {
  const id = String(pageId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('This Page link is invalid.');
  }
  const user = await currentFaceHubUser();
  const { data: page, error: pageError } = await supabase.from('pages')
    .select('id, name, description, theme_color, follower_count, avatar_path, cover_path')
    .eq('id', id).maybeSingle();
  if (pageError) throw pageError;
  if (!page) throw new Error('This Page is unavailable.');
  const [{ data: posts, error: postsError }, { data: followed, error: followError }] = await Promise.all([
    supabase.from('page_posts').select('id, body, media_path, media_type, pinned, created_at')
      .eq('page_id', id).order('created_at', { ascending: false }).limit(50),
    supabase.from('page_followers').select('page_id').eq('page_id', id).eq('user_id', user.id).maybeSingle()
  ]);
  if (postsError) throw postsError;
  if (followError) throw followError;
  const postIds = (posts || []).map(post => post.id);
  const { data: summaries, error: summaryError } = postIds.length
    ? await supabase.rpc('get_page_post_engagement_summary', { p_post_ids: postIds })
    : { data: [], error: null };
  if (summaryError) throw summaryError;
  const summaryById = new Map((summaries || []).map(row => [row.post_id, row]));
  const repostCounts = await loadPagePostRepostCounts(postIds);
  const mappedPosts = await Promise.all((posts || []).map(async post => ({
    id: post.id, createdAt: post.created_at, text: post.body || '', pinned: !!post.pinned,
    time: new Date(post.created_at).toLocaleString(),
    reactionCount: Number(summaryById.get(post.id)?.reaction_count || 0),
    commentCount: Number(summaryById.get(post.id)?.comment_count || 0),
    myReaction: summaryById.get(post.id)?.my_reaction || null,
    reposts: repostCounts.get(post.id) || 0,
    media: post.media_path ? { type: post.media_type, url: await signedSocialMedia(post.media_path), storagePath: post.media_path } : null
  })));
  const targetPageReposts = await loadPageRepostCards(page.id);
  return {
    id: page.id, name: page.name, bio: page.description || '',
    themeColor: page.theme_color || '#1877F2', followers: Number(page.follower_count || 0),
    avatar: page.avatar_path ? await signedSocialMedia(page.avatar_path) : '',
    cover: page.cover_path ? await signedSocialMedia(page.cover_path) : '',
    isFollowing: !!followed, posts: [...mappedPosts, ...targetPageReposts].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
  };
}

export async function loadPagePostById(postId) {
  const id = String(postId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('This Page post link is invalid.');
  }
  const { data: post, error } = await supabase.from('page_posts')
    .select('id, page_id, body, media_path, media_type, pinned, created_at, page:pages!inner(id, name, description, theme_color, avatar_path)')
    .eq('id', id).maybeSingle();
  if (error) throw error;
  if (!post) throw new Error('This Page post is no longer available.');
  return {
    id: post.id, pageId: post.page_id, text: post.body || '', pinned: !!post.pinned,
    time: new Date(post.created_at).toLocaleString(),
    page: {
      id: post.page.id, name: post.page.name, bio: post.page.description || '',
      themeColor: post.page.theme_color || '#1877F2',
      avatar: post.page.avatar_path ? await signedSocialMedia(post.page.avatar_path) : ''
    },
    media: post.media_path ? { type: post.media_type, url: await signedSocialMedia(post.media_path), storagePath: post.media_path } : null
  };
}

async function managePageAdmin(pageId, userId, action) {
  const cleanUserId = String(userId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cleanUserId)) {
    throw new Error('Enter a valid FaceHUB account ID.');
  }
  const { data, error } = await supabase.rpc('facehub_manage_page_admin', {
    p_page_id: pageId, p_user_id: cleanUserId, p_action: action
  });
  if (error) throw error;
  return !!data;
}

export async function addPageAdmin(pageId, userId) {
  return managePageAdmin(pageId, userId, 'add');
}

export async function removePageAdmin(pageId, userId) {
  return managePageAdmin(pageId, userId, 'remove');
}

export async function createPagePost(pageId, body, file = null) {
  const user = await currentFaceHubUser();
  const id = String(pageId || '').trim();
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(id)) throw new Error('Choose a valid destination Page.');
  const cleanBody = typeof body === 'string' ? body.trim() : '';
  if (!cleanBody && !file) throw new Error('Write something or attach a photo or video before publishing.');
  if (file) {
    const allowedTypes = new Set(['image/jpeg','image/png','image/webp','image/avif','video/mp4','video/webm','video/quicktime']);
    if (!allowedTypes.has(file.type)) {
      throw new Error('Unsupported media format. Use JPG, PNG, WebP, AVIF, MP4, WebM, or MOV.');
    }
    if (!Number.isFinite(file.size) || file.size <= 0 || file.size > 100 * 1024 * 1024) {
      throw new Error('Page media must be larger than 0 bytes and no larger than 100 MB.');
    }
  }

  const media = await uploadSocialMedia(user, 'pages', id, file);
  const { data, error } = await supabase.from('page_posts').insert({
    page_id: id, author_id: user.id, body: cleanBody,
    media_path: media.path, media_type: media.type
  }).select('id, page_id, author_id, body, media_path, media_type, pinned, created_at').single();
  if (error) {
    if (media.path) {
      const { error: cleanupError } = await supabase.storage.from('facehub-media').remove([media.path]);
      if (cleanupError) {
        const { error: queueError } = await supabase.rpc('facehub_enqueue_page_media_cleanup', {
          p_page_id: id,
          p_storage_path: media.path
        });
        if (queueError) {
          throw new Error(
            `Page post publishing failed: ${error.message}. Media cleanup also failed (${cleanupError.message}) and could not be queued (${queueError.message}).`
          );
        }
        try {
          const cleanup = await retryPageMediaCleanup();
          if (cleanup.failed > 0 || cleanup.remaining > 0) {
            throw new Error('Some uploaded media cleanup jobs remain queued for retry.');
          }
        } catch (workerError) {
          throw new Error(
            `Page post publishing failed: ${error.message}. Media cleanup is safely queued for retry (${cleanupError.message}). Worker status: ${workerError.message}`
          );
        }
      }
    }
    throw error;
  }
  if (!data) throw new Error('Page post was not created.');
  return data;
}

export async function createPagePostRepost(sourcePostId, caption = '', targetPageId = null) {
  const user = await currentFaceHubUser();
  const sourceId = String(sourcePostId || '').trim();
  const targetId = targetPageId ? String(targetPageId).trim() : null;
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(sourceId)) throw new Error('The original Page post is invalid.');
  if (targetId && !uuidPattern.test(targetId)) throw new Error('Choose a valid destination Page.');
  const cleanCaption = String(caption || '').trim();
  if (cleanCaption.length > 3000) throw new Error('Repost captions must be 3,000 characters or fewer.');
  const { data, error } = await supabase.from('page_post_reposts').insert({
    source_post_id: sourceId, user_id: user.id, target_page_id: targetId, caption: cleanCaption
  }).select('id, source_post_id, target_page_id, created_at').single();
  if (error?.code === '23505') throw new Error('You have already reposted this Page post to that destination.');
  if (error) throw error;
  const { data: source, error: sourceError } = await supabase.from('page_posts')
    .select('author_id').eq('id', sourceId).maybeSingle();
  if (!sourceError && source?.author_id && source.author_id !== user.id) {
    await awardAffinitySafely(source.author_id, 'repost', data.id);
  }
  return data;
}

export async function deletePagePostRepost(repostId) {
  const id = String(repostId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('The repost ID is invalid.');
  }
  const { data, error } = await supabase.from('page_post_reposts').delete().eq('id', id).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('Repost not found or you do not have permission to remove it.');
  return data;
}

export async function deletePage(pageId) {
  const user = await currentFaceHubUser();
  if (!pageId) throw new Error('Page not found.');
  const { data: page, error: pageError } = await supabase.from('pages')
    .select('id, avatar_path, cover_path').eq('id', pageId).eq('created_by', user.id).maybeSingle();
  if (pageError) throw pageError;
  if (!page) throw new Error('Only the Page creator can permanently delete this Page.');
  const { data: posts, error: postsError } = await supabase.from('page_posts').select('media_path').eq('page_id', pageId);
  if (postsError) throw postsError;
  const paths = [...new Set([page.avatar_path, page.cover_path, ...(posts || []).map(row => row.media_path)].filter(Boolean))];
  const { data: deleted, error } = await supabase.from('pages').delete()
    .eq('id', pageId).eq('created_by', user.id).select('id').maybeSingle();
  if (error) throw error;
  if (!deleted) throw new Error('Page was not deleted. Check that you are its creator.');
  if (paths.length) {
    const cleanup = await supabase.storage.from('facehub-media').remove(paths);
    if (cleanup.error) console.warn('[FaceHUB] Page deleted; media cleanup can be retried:', cleanup.error.message);
  }
  return true;
}

export async function updatePageSettings(pageId, fields) {
  const patch = {};
  if (typeof fields.name === 'string') patch.name = fields.name.trim();
  if (typeof fields.description === 'string') patch.description = fields.description.trim();
  if (typeof fields.themeColor === 'string' && /^#[0-9a-f]{6}$/i.test(fields.themeColor)) patch.theme_color = fields.themeColor;
  if (typeof fields.category === 'string') {
    const category = fields.category.trim().slice(0, 60);
    if (!category) throw new Error('Page category cannot be empty.');
    patch.category = category;
  }
  const allowedCtas = ['Follow', 'Message', 'Learn More', 'Shop Now', 'Call Now'];
  if (typeof fields.ctaType === 'string') {
    if (!allowedCtas.includes(fields.ctaType)) throw new Error('Choose a valid Page action.');
    patch.cta_type = fields.ctaType;
  }
  if (typeof fields.ctaLabel === 'string') patch.cta_label = fields.ctaLabel.trim().slice(0, 40);
  if (typeof fields.ctaUrl === 'string') {
    const ctaUrl = fields.ctaUrl.trim().slice(0, 500);
    if (ctaUrl && !/^(https:\/\/|tel:|mailto:)/i.test(ctaUrl)) {
      throw new Error('CTA link must start with https://, tel:, or mailto:.');
    }
    patch.cta_url = ctaUrl;
  }
  const { data, error } = await supabase.from('pages').update(patch)
    .eq('id', pageId).select('id, name, description, category, cta_type, cta_label, cta_url, theme_color, follower_count').single();
  if (error) throw error;
  return data;
}

export async function uploadPageBranding(pageId, file, kind = 'avatar') {
  const user = await currentFaceHubUser();
  if (!file || !file.type.startsWith('image/')) throw new Error('Choose an image file.');
  if (!['avatar','cover'].includes(kind)) throw new Error('Invalid Page image type.');
  const media = await uploadSocialMedia(user, 'page-branding', pageId, file);
  const field = kind === 'cover' ? 'cover_path' : 'avatar_path';
  const { error } = await supabase.from('pages').update({ [field]: media.path })
    .eq('id', pageId).eq('created_by', user.id).select('id').single();
  if (error) { await supabase.storage.from('facehub-media').remove([media.path]); throw error; }
  return await signedSocialMedia(media.path);
}

export async function updatePagePost(postId, body) {
  const cleanBody = String(body ?? '').trim();
  if (!cleanBody) throw new Error('Page post text cannot be empty.');
  if (cleanBody.length > 5000) throw new Error('Page posts must be 5,000 characters or fewer.');
  const { data, error } = await supabase.from('page_posts')
    .update({ body: cleanBody })
    .eq('id', postId)
    .select('id, page_id, body, updated_at')
    .single();
  if (error) throw error;
  if (!data) throw new Error('Page post not found or you do not have permission to edit it.');
  return data;
}

export async function setPagePostPinned(postId, pinned) {
  const { data, error } = await supabase.from('page_posts').update({ pinned })
    .eq('id', postId).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('Page post not found or you do not have permission to change its pin.');
  return data;
}

export async function deletePagePost(postId) {
  const id = String(postId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('The Page post ID is invalid.');
  }

  // Read the media path before deleting the row so storage cleanup happens
  // only after the database confirms this caller was allowed to delete it.
  const { data: post, error: lookupError } = await supabase.from('page_posts')
    .select('id, media_path').eq('id', id).maybeSingle();
  if (lookupError) throw lookupError;
  if (!post) throw new Error('Page post not found or you do not have permission to delete it.');

  const { data: deleted, error: deleteError } = await supabase.from('page_posts')
    .delete().eq('id', id).select('id').maybeSingle();
  if (deleteError) throw deleteError;
  if (!deleted) throw new Error('Page post was not deleted. It may have already been removed or you may not have permission.');

  if (post.media_path) {
    try {
      const cleanup = await retryPageMediaCleanup();
      if (cleanup.failed > 0 || cleanup.remaining > 0) {
        throw new Error('Some Page media cleanup jobs remain queued for retry.');
      }
    } catch (cleanupError) {
      throw new Error(
        `Page post was deleted. Its media cleanup has been durably queued and will retry on a later app session (${cleanupError.message}).`
      );
    }
  }
  return deleted;
}

export async function followPage(pageId) {
  const user = await currentFaceHubUser();
  const { error } = await supabase.from('page_followers').insert({ page_id: pageId, user_id: user.id });
  if (error && error.code !== '23505') throw error;
}

export async function unfollowPage(pageId) {
  const user = await currentFaceHubUser();
  const { error } = await supabase.from('page_followers').delete()
    .eq('page_id', pageId).eq('user_id', user.id);
  if (error) throw error;
}

export async function listPublicChannels() {
  await currentFaceHubUser();
  const { data, error } = await supabase.from('channels')
    .select('id, name, description, handle, subscriber_count, created_at')
    .eq('is_public', true).order('subscriber_count', { ascending: false }).limit(50);
  if (error) throw error;
  return data || [];
}

export async function joinPublicChannel(channelId) {
  const user = await currentFaceHubUser();
  const { data: channel, error: channelError } = await supabase.from('channels')
    .select('id, is_public').eq('id', channelId).maybeSingle();
  if (channelError) throw channelError;
  if (!channel || !channel.is_public) throw new Error('This Channel is not publicly joinable.');
  const { error } = await supabase.from('channel_members')
    .insert({ channel_id: channelId, user_id: user.id, role: 'subscriber' });
  if (error && error.code !== '23505') throw error;
  return loadChannelDashboard(channelId);
}

export async function leaveChannel(channelId) {
  const user = await currentFaceHubUser();
  const { data, error } = await supabase.from('channel_members').delete()
    .eq('channel_id', channelId).eq('user_id', user.id).select('user_id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('Membership not found or the Channel owner cannot leave their own Channel.');
  return true;
}

export async function createChannel(name, description = '', isPublic = true) {
  const user = await currentFaceHubUser();
  const cleanName = String(name || '').trim();
  if (cleanName.length < 2 || cleanName.length > 100) throw new Error('Channel name must be 2–100 characters.');
  const cleanDescription = String(description || '').trim();
  const publicFlag = !!isPublic;
  const requestKey = 'channel:' + user.id + ':' + JSON.stringify([cleanName, cleanDescription, publicFlag]);
  return runSocialCreationOnce(requestKey, async () => {
    const { data: channel, error } = await supabase.from('channels').insert({
      created_by: user.id, name: cleanName, description: cleanDescription, is_public: publicFlag
    }).select('id').single();
    if (error) throw error;
    const handle = `fh_${channel.id.replace(/-/g, '').slice(0, 12)}`;
    const updated = await supabase.from('channels').update({ handle }).eq('id', channel.id);
    if (updated.error) { await supabase.from('channels').delete().eq('id', channel.id); throw updated.error; }
    const member = await supabase.from('channel_members').insert({ channel_id: channel.id, user_id: user.id, role: 'owner' });
    if (member.error) { await supabase.from('channels').delete().eq('id', channel.id); throw member.error; }
    return channel.id;
  });
}
export async function loadChannelDashboard(channelId = null) {
  const user = await currentFaceHubUser();
  const { data: ownedChannels, error: listError } = await supabase.from('channels').select('id, name').eq('created_by', user.id).order('created_at', { ascending: true });
  if (listError) throw listError;
  const requestedChannelId = channelId || (ownedChannels || [])[0]?.id || '00000000-0000-0000-0000-000000000000';
  let { data: channel, error } = await supabase.from('channels').select('id, created_by, name, description, is_public, handle, subscriber_count, sign_messages, created_at')
    .eq('id', requestedChannelId).maybeSingle();
  if (error) throw error;
  if (!channel) {
    return { id: null, ownedChannels: ownedChannels || [], name: '', handle: '', description: '', isPublic: true, subscribers: [], subscriberCount: 0, messages: [], signMessages: true, silentDefault: false, role: '' };
  }
  const [{ data: messages, error: messagesError }, { data: membership, error: membershipError }] = await Promise.all([
    supabase.from('channel_messages')
      .select('id, author_id, body, media_path, media_type, message_type, poll_options, pinned, silent, signed_author, created_at')
      .eq('channel_id', channel.id).order('created_at', { ascending: false }).limit(100),
    supabase.from('channel_members').select('role').eq('channel_id', channel.id).eq('user_id', user.id).maybeSingle()
  ]);
  if (messagesError) throw messagesError;
  if (membershipError) throw membershipError;
  let activeRole = membership?.role || null;
  if (!membership) {
    if (!channel.is_public) throw new Error('This is a private Channel. You must be invited to join.');
    const added = await supabase.from('channel_members').insert({ channel_id: channel.id, user_id: user.id, role: 'subscriber' });
    if (added.error && added.error.code !== '23505') throw added.error;
    activeRole = 'subscriber';
  }
  const authorIds = [...new Set((messages || []).map(message => message.author_id))];
  const authorProfileById = await loadOptionalProfiles(authorIds, 'Channel message author');
  const authorById = new Map([...authorProfileById].map(([id, profile]) => [id, profile.display_name]));
  const messageIds = (messages || []).filter(message => message.message_type === 'poll').map(message => message.id);
  const { data: votes, error: votesError } = messageIds.length
    ? await supabase.from('channel_poll_votes').select('message_id, option_index').eq('user_id', user.id).in('message_id', messageIds)
    : { data: [], error: null };
  if (votesError) throw votesError;
  const voteByMessage = new Map((votes || []).map(vote => [vote.message_id, vote.option_index]));
  const mapped = await Promise.all((messages || []).map(async message => ({
    id: message.id, type: message.message_type, author: message.signed_author ? (authorById.get(message.author_id) || 'Channel Admin') : '',
    time: new Date(message.created_at).toLocaleString(), text: message.body,
    question: message.body, options: message.poll_options || [],
    votedIndex: voteByMessage.has(message.id) ? voteByMessage.get(message.id) : null,
    pinned: message.pinned, silent: message.silent, views: 0,
    media: message.media_path ? {
      type: message.media_type, url: await signedSocialMediaForFeed(message.media_path), storagePath: message.media_path
    } : null
  })));
  return {
    id: channel.id, ownedChannels: ownedChannels || [], name: channel.name, handle: channel.handle || channel.id,
    description: channel.description, isPublic: channel.is_public,
    subscribers: [{ name: user.email || 'You', role: activeRole || 'subscriber' }],
    subscriberCount: channel.subscriber_count || 0, messages: mapped,
    signMessages: channel.sign_messages !== false, silentDefault: false, role: activeRole || 'subscriber'
  };
}

export async function deleteChannel(channelId) {
  const user = await currentFaceHubUser();
  if (!channelId) throw new Error('Channel not found.');
  const { data: channel, error: channelError } = await supabase.from('channels')
    .select('id').eq('id', channelId).eq('created_by', user.id).maybeSingle();
  if (channelError) throw channelError;
  if (!channel) throw new Error('Only the Channel creator can permanently delete this Channel.');
  const { data: messages, error: messagesError } = await supabase.from('channel_messages')
    .select('media_path').eq('channel_id', channelId);
  if (messagesError) throw messagesError;
  const paths = [...new Set((messages || []).map(row => row.media_path).filter(Boolean))];
  const { data: deleted, error } = await supabase.from('channels').delete()
    .eq('id', channelId).eq('created_by', user.id).select('id').maybeSingle();
  if (error) throw error;
  if (!deleted) throw new Error('Channel was not deleted. Check that you are its creator.');
  if (paths.length) {
    const cleanup = await supabase.storage.from('facehub-media').remove(paths);
    if (cleanup.error) console.warn('[FaceHUB] Channel deleted; media cleanup can be retried:', cleanup.error.message);
  }
  return true;
}

export async function updateChannelSettings(channelId, fields) {
  const patch = {};
  if (typeof fields.name === 'string') patch.name = fields.name.trim();
  if (typeof fields.description === 'string') patch.description = fields.description.trim();
  if (typeof fields.isPublic === 'boolean') patch.is_public = fields.isPublic;
  if (typeof fields.signMessages === 'boolean') patch.sign_messages = fields.signMessages;
  const { data, error } = await supabase.from('channels').update(patch)
    .eq('id', channelId).select('id, name, description, is_public, handle, subscriber_count, sign_messages').single();
  if (error) throw error;
  return data;
}

export async function sendChannelBroadcast(channelId, body = '', file = null, { signed = true, silent = false } = {}) {
  const user = await currentFaceHubUser();
  const cleanChannelId = String(channelId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cleanChannelId)) {
    throw new Error('Choose a valid Channel before publishing.');
  }
  const cleanBody = String(body || '').trim();
  if (!cleanBody && !file) throw new Error('Write a broadcast or attach a photo/video.');
  if (cleanBody.length > 10000) throw new Error('Channel broadcasts must be 10,000 characters or fewer.');
  if (file) {
    const allowedTypes = new Set(['image/jpeg','image/png','image/webp','image/avif','video/mp4','video/webm','video/quicktime']);
    const size = Number(file.size);
    if (!allowedTypes.has(String(file.type || '').toLowerCase())) {
      throw new Error('Unsupported Channel media. Use JPG, PNG, WebP, AVIF, MP4, WebM, or MOV.');
    }
    if (!Number.isFinite(size) || size <= 0 || size > 20 * 1024 * 1024) {
      throw new Error('Channel media must be larger than 0 bytes and no larger than 20 MB.');
    }
  }
  const media = await uploadSocialMedia(user, 'channels', cleanChannelId, file);
  const { data, error } = await supabase.from('channel_messages').insert({
    channel_id: cleanChannelId, author_id: user.id, body: cleanBody,
    media_path: media.path, media_type: media.type,
    message_type: 'post', signed_author: signed, silent
  }).select().single();
  if (error) {
    if (media.path) await supabase.storage.from('facehub-media').remove([media.path]);
    throw error;
  }
  return data;
}

export async function createChannelPoll(channelId, question, options) {
  const user = await currentFaceHubUser();
  const cleanChannelId = String(channelId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cleanChannelId)) {
    throw new Error('Choose a valid Channel before creating a poll.');
  }
  const cleanQuestion = String(question || '').trim();
  const cleanOptions = Array.isArray(options)
    ? [...new Set(options.map(value => String(value || '').trim()).filter(Boolean))]
    : [];
  if (!cleanQuestion || cleanQuestion.length > 500) throw new Error('Poll questions must be between 1 and 500 characters.');
  if (cleanOptions.length < 2 || cleanOptions.length > 5 || cleanOptions.some(value => value.length > 100)) {
    throw new Error('A Channel poll needs 2–5 options, each no longer than 100 characters.');
  }
  const pollOptions = cleanOptions.map(text => ({ text, votes: 0 }));
  const { data, error } = await supabase.from('channel_messages').insert({
    channel_id: cleanChannelId, author_id: user.id, body: cleanQuestion,
    message_type: 'poll', poll_options: pollOptions, signed_author: true
  }).select().single();
  if (error) throw error;
  return data;
}

export async function voteChannelPoll(messageId, optionIndex) {
  const user = await currentFaceHubUser();
  const { error } = await supabase.from('channel_poll_votes').insert({
    message_id: messageId, user_id: user.id, option_index: optionIndex
  });
  if (error?.code === '23505') throw new Error('You have already voted in this poll.');
  if (error) throw error;
}

export async function setChannelMessagePinned(channelId, messageId, pinned) {
  if (pinned) {
    const clear = await supabase.from('channel_messages').update({ pinned: false }).eq('channel_id', channelId);
    if (clear.error) throw clear.error;
  }
  const { error } = await supabase.from('channel_messages').update({ pinned })
    .eq('id', messageId).eq('channel_id', channelId);
  if (error) throw error;
}

export async function deleteChannelMessage(messageId) {
  const { data, error } = await supabase.from('channel_messages').delete()
    .eq('id', messageId).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('Broadcast not found or you do not have permission to delete it.');
  return data;
}

export async function updateChannelMessage(messageId, body) {
  const cleanBody = String(body || '').trim();
  if (!cleanBody || cleanBody.length > 10000) throw new Error('Message must be between 1 and 10,000 characters.');
  const { data, error } = await supabase.from('channel_messages').update({ body: cleanBody })
    .eq('id', messageId).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('Broadcast not found or you do not have permission to edit it.');
  return data;
}

export function watchAuth(callback) {
  return supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') verifiedRecoveryUserId = null;
    callback(event, session);
  });
}


// Page post engagement is intentionally separate from personal-feed engagement.
export async function loadPagePostEngagement(postId) {
  const user = await currentFaceHubUser();
  const [{ data: summaryRows, error: summaryError }, { data: comments, error: commentsError }] = await Promise.all([
    supabase.rpc('get_page_post_engagement_summary', { p_post_ids: [postId] }),
    supabase.from('page_post_comments')
      .select('id, author_id, body, created_at, updated_at')
      .eq('post_id', postId)
      .order('created_at', { ascending: true })
      .limit(100)
  ]);
  if (summaryError) throw summaryError;
  if (commentsError) throw commentsError;
  const summary = (summaryRows || []).find(row => row.post_id === postId);
  const authorIds = [...new Set((comments || []).map(comment => comment.author_id))];
  const profileById = await loadOptionalProfiles(authorIds, 'Page comment author');
  return {
    reactionCount: Number(summary?.reaction_count || 0),
    myReaction: summary?.my_reaction || null,
    commentCount: Number(summary?.comment_count || 0),
    comments: (comments || []).map(comment => ({
      ...comment,
      author: profileById.get(comment.author_id)?.display_name || 'FaceHUB member',
      avatar: profileById.get(comment.author_id)?.avatar_url || '',
      isOwn: comment.author_id === user.id
    }))
  };
}

export async function setPagePostReaction(postId, reaction = 'like') {
  const { data, error } = await supabase.rpc('set_page_post_reaction', {
    p_post_id: postId, p_reaction: reaction
  });
  if (error) throw error;
  return !!data;
}

export async function addPagePostComment(postId, body) {
  const cleanBody = String(body || '').trim();
  if (!cleanBody || cleanBody.length > 3000) {
    throw new Error('Comment must be between 1 and 3000 characters.');
  }
  const { data, error } = await supabase.rpc('add_page_post_comment', {
    p_post_id: postId, p_body: cleanBody
  });
  if (error) throw error;
  return data;
}

export async function updatePagePostComment(commentId, body) {
  const cleanBody = String(body || '').trim();
  if (!cleanBody || cleanBody.length > 3000) {
    throw new Error('Comment must be between 1 and 3000 characters.');
  }
  const { data, error } = await supabase.from('page_post_comments')
    .update({ body: cleanBody }).eq('id', commentId)
    .select('id, post_id, author_id, body, created_at, updated_at').single();
  if (error) throw error;
  return data;
}

export async function deletePagePostComment(commentId) {
  const { data, error } = await supabase.from('page_post_comments').delete()
    .eq('id', commentId).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('Comment not found or you do not have permission to delete it.');
  return data;
}


let messengerPresenceChannel = null;
let messengerPresenceUserId = null;
let messengerPresenceGeneration = 0;

export async function stopMessengerPresence() {
  messengerPresenceGeneration++;
  const channel = messengerPresenceChannel;
  messengerPresenceChannel = null;
  messengerPresenceUserId = null;
  window.dispatchEvent(new CustomEvent('facehub:messenger-presence', { detail: [] }));
  if (channel) await supabase.removeChannel(channel);
}

export async function startMessengerPresence(userId) {
  if (!userId) return stopMessengerPresence();
  if (messengerPresenceChannel && messengerPresenceUserId === userId) return;

  // Claim the generation before awaiting channel cleanup. Concurrent lifecycle
  // events can otherwise create duplicate Presence channels for one account.
  const generation = ++messengerPresenceGeneration;
  const previousChannel = messengerPresenceChannel;
  messengerPresenceChannel = null;
  messengerPresenceUserId = null;
  window.dispatchEvent(new CustomEvent('facehub:messenger-presence', { detail: [] }));
  if (previousChannel) await supabase.removeChannel(previousChannel);
  if (generation !== messengerPresenceGeneration) return;

  messengerPresenceUserId = userId;
  const channel = supabase.channel('facehub:messenger:presence', {
    config: { private: true, presence: { key: userId } }
  });
  messengerPresenceChannel = channel;
  let snapshotGeneration = 0;

  const publishOnlinePeople = async () => {
    const snapshot = ++snapshotGeneration;
    if (generation !== messengerPresenceGeneration || messengerPresenceChannel !== channel) return;
    const presence = channel.presenceState();
    const ids = [...new Set(Object.values(presence).flat()
      .map(entry => entry?.user_id).filter(id => typeof id === 'string' && id !== userId && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)))];
    if (!ids.length) {
      if (generation !== messengerPresenceGeneration || messengerPresenceChannel !== channel || snapshot !== snapshotGeneration) return;
      window.dispatchEvent(new CustomEvent('facehub:messenger-presence', { detail: [] }));
      return;
    }
    // Presence payloads are untrusted. Resolve identity, name and avatar from
    // the profiles table rather than displaying client-supplied profile data.
    const { data, error } = await supabase.from('profiles')
      .select('id, display_name, avatar_url').in('id', ids).order('display_name', { ascending: true });
    if (error) {
      console.warn('[FaceHUB] Could not resolve online Messenger profiles:', error.message);
      return;
    }
    if (generation !== messengerPresenceGeneration || messengerPresenceChannel !== channel || snapshot !== snapshotGeneration) return;
    window.dispatchEvent(new CustomEvent('facehub:messenger-presence', {
      detail: (data || []).map(profile => ({
        id: profile.id, name: profile.display_name || 'FaceHUB member',
        avatar: profile.avatar_url || ''
      }))
    }));
  };

  channel.on('presence', { event: 'sync' }, () => { publishOnlinePeople().catch(console.error); });
  channel.on('presence', { event: 'join' }, () => { publishOnlinePeople().catch(console.error); });
  channel.on('presence', { event: 'leave' }, () => { publishOnlinePeople().catch(console.error); });
  channel.subscribe(async status => {
    if (generation !== messengerPresenceGeneration || messengerPresenceChannel !== channel) return;
    if (status === 'SUBSCRIBED') {
      window.dispatchEvent(new CustomEvent('facehub:messenger-presence-subscribed', { detail: { userId } }));
      const trackStatus = await channel.track({ user_id: userId, online_at: new Date().toISOString() });
      if (trackStatus !== 'ok') console.warn('[FaceHUB] Messenger presence tracking returned:', trackStatus);
      await publishOnlinePeople();
    } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
      console.warn('[FaceHUB] Messenger presence channel status:', status);
      window.dispatchEvent(new CustomEvent('facehub:messenger-presence-failed', { detail: { userId, status } }));
      // Clear stale online indicators and release the failed channel.
      stopMessengerPresence().catch(error => {
        console.warn('[FaceHUB] Failed presence channel cleanup:', error.message || error);
      });
    }
  });
}


export async function loadFriendsHubData() {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  const userId = authData.user?.id;
  if (!userId) throw new Error('Sign in to view Friends.');
  const [requestsResult, blockedResult, followingResult, profilesResult] = await Promise.all([
    supabase.from('friend_requests')
      .select('id, requester_id, recipient_id, status, created_at, updated_at, responded_at')
      .or('requester_id.eq.' + userId + ',recipient_id.eq.' + userId)
      .order('created_at', { ascending: false }),
    supabase.from('blocked_users').select('blocked_id, created_at')
      .eq('blocker_id', userId).order('created_at', { ascending: false }),
    supabase.from('follows').select('following_id').eq('follower_id', userId),
    supabase.from('profiles').select('id, display_name, username, bio, avatar_url, cover_url, location, work, education, hometown, created_at')
      .neq('id', userId).order('display_name', { ascending: true }).limit(200)
  ]);
  if (requestsResult.error) throw requestsResult.error;
  if (blockedResult.error) throw blockedResult.error;
  if (followingResult.error) throw followingResult.error;
  if (profilesResult.error) throw profilesResult.error;
  const requests = requestsResult.data || [];
  const blocks = blockedResult.data || [];
  const profileIds = [...new Set([
    ...(profilesResult.data || []).map(p => p.id),
    ...requests.map(r => r.requester_id === userId ? r.recipient_id : r.requester_id),
    ...blocks.map(b => b.blocked_id)
  ])];
  const { data: fullProfiles, error: fullProfilesError } = profileIds.length
    ? await supabase.from('profiles')
        .select('id, display_name, username, bio, avatar_url, cover_url, location, work, education, hometown, created_at')
        .in('id', profileIds)
    : { data: [], error: null };
  if (fullProfilesError) throw fullProfilesError;
  const profileById = new Map((fullProfiles || []).map(p => [p.id, p]));
  const mutualChunks = [];
  for (let i = 0; i < profileIds.length; i += 200) mutualChunks.push(profileIds.slice(i, i + 200));
  const mutualResults = await Promise.all(mutualChunks.map(p_target_ids =>
    supabase.rpc('get_friend_mutual_counts', { p_target_ids })
  ));
  const mutualRows = [];
  for (const result of mutualResults) {
    if (result.error) throw result.error;
    mutualRows.push(...(result.data || []));
  }
  const mutualById = new Map(mutualRows.map(row => [row.target_user_id, Number(row.mutual_count || 0)]));
  const enrich = profile => profile ? { ...profile, mutualCount: mutualById.get(profile.id) || 0 } : null;
  const following = new Set((followingResult.data || []).map(row => row.following_id));
  const blockedIds = new Set(blocks.map(row => row.blocked_id));
  const visibleProfiles = (profilesResult.data || []).filter(p => !blockedIds.has(p.id));
  const accepted = requests.filter(r => r.status === 'accepted');
  const incoming = requests.filter(r => r.status === 'pending' && r.recipient_id === userId);
  const outgoing = requests.filter(r => r.status === 'pending' && r.requester_id === userId);
  const friendIds = new Set(accepted.map(r => r.requester_id === userId ? r.recipient_id : r.requester_id));
  const pendingIds = new Set([...incoming, ...outgoing].map(r => r.requester_id === userId ? r.recipient_id : r.requester_id));
  const friends = accepted.map(r => {
    const id = r.requester_id === userId ? r.recipient_id : r.requester_id;
    return { ...enrich(profileById.get(id)), requestId: r.id, addedAt: r.responded_at || r.updated_at || r.created_at, following: following.has(id) };
  }).filter(p => p.id);
  const mapRequest = r => {
    const id = r.requester_id === userId ? r.recipient_id : r.requester_id;
    return { ...enrich(profileById.get(id)), requestId: r.id, createdAt: r.created_at };
  };
  const suggestions = visibleProfiles
    .filter(p => !friendIds.has(p.id) && !pendingIds.has(p.id))
    .map(enrich)
    .sort((a, b) => (b.mutualCount - a.mutualCount) ||
      ((Date.parse(b.created_at || '') || 0) - (Date.parse(a.created_at || '') || 0)) ||
      String(a.display_name || '').localeCompare(String(b.display_name || '')));
  return {
    userId, friends, incoming: incoming.map(mapRequest), outgoing: outgoing.map(mapRequest),
    suggestions, blocked: blocks.map(b => ({ ...enrich(profileById.get(b.blocked_id)), blockedAt: b.created_at })).filter(p => p.id),
    followingIds: [...following]
  };
}

export async function sendFriendRequest(targetUserId) {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  const userId = authData.user?.id;
  if (!userId || !targetUserId || targetUserId === userId) throw new Error('Choose another FaceHUB member.');
  const { data: blocks, error: blocksError } = await supabase.from('blocked_users')
    .select('blocker_id, blocked_id')
    .or('and(blocker_id.eq.' + userId + ',blocked_id.eq.' + targetUserId + '),and(blocker_id.eq.' + targetUserId + ',blocked_id.eq.' + userId + ')');
  if (blocksError) throw blocksError;
  if (blocks?.length) throw new Error('This person is unavailable.');
  const { data: related, error } = await supabase.from('friend_requests')
    .select('id, requester_id, recipient_id, status')
    .or('requester_id.eq.' + userId + ',recipient_id.eq.' + userId);
  if (error) throw error;
  const existing = (related || []).find(r =>
    ['pending','accepted'].includes(r.status) &&
    ((r.requester_id === userId && r.recipient_id === targetUserId) ||
     (r.requester_id === targetUserId && r.recipient_id === userId)));
  if (existing?.status === 'accepted') throw new Error('You are already friends.');
  if (existing?.status === 'pending') {
    if (existing.recipient_id === userId) {
      throw new Error('This person already sent you a request. Open Requests to confirm it.');
    }
    throw new Error('A request is already pending.');
  }
  const { error: insertError } = await supabase.from('friend_requests')
    .insert({ requester_id: userId, recipient_id: targetUserId });
  if (insertError) {
    if (insertError.code === '23505') throw new Error('A request already exists for this person.');
    throw insertError;
  }
  return { accepted: false };
}

export async function respondFriendRequest(requestId, action) {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  if (!authData.user) throw new Error('Sign in to manage requests.');
  const status = action === 'confirm' ? 'accepted' : action === 'delete' ? 'declined' : null;
  if (!status) throw new Error('Invalid friend request action.');
  const { data, error } = await supabase.from('friend_requests').update({ status })
    .eq('id', requestId).eq('recipient_id', authData.user.id).eq('status', 'pending')
    .select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('This friend request is no longer pending.');
}

export async function cancelFriendRequest(requestId) {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  if (!authData.user) throw new Error('Sign in to manage sent requests.');
  const { data, error } = await supabase.from('friend_requests').update({ status: 'cancelled' })
    .eq('id', requestId).eq('requester_id', authData.user.id).eq('status', 'pending')
    .select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('This sent request is no longer pending.');
}

export async function unfriendUser(targetUserId) {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  const userId = authData.user?.id;
  if (!userId) throw new Error('Sign in to manage friends.');
  const { error } = await supabase.from('friend_requests').delete()
    .eq('status', 'accepted')
    .or('and(requester_id.eq.' + userId + ',recipient_id.eq.' + targetUserId + '),and(requester_id.eq.' + targetUserId + ',recipient_id.eq.' + userId + ')');
  if (error) throw error;
}

export async function blockFriendUser(targetUserId) {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  const userId = authData.user?.id;
  if (!userId || !targetUserId || targetUserId === userId) throw new Error('Choose another FaceHUB member.');
  const { error: blockError } = await supabase.from('blocked_users')
    .insert({ blocker_id: userId, blocked_id: targetUserId });
  if (blockError && blockError.code !== '23505') throw blockError;
  const cleanup = await supabase.from('friend_requests').delete()
    .or('and(requester_id.eq.' + userId + ',recipient_id.eq.' + targetUserId + '),and(requester_id.eq.' + targetUserId + ',recipient_id.eq.' + userId + ')');
  if (cleanup.error) throw cleanup.error;
  const unfollow = await supabase.from('follows').delete()
    .eq('follower_id', userId).eq('following_id', targetUserId);
  if (unfollow.error) throw unfollow.error;
}

export async function unblockFriendUser(targetUserId) {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  const userId = authData.user?.id;
  if (!userId) throw new Error('Sign in to manage blocked users.');
  const { error } = await supabase.from('blocked_users').delete()
    .eq('blocker_id', userId).eq('blocked_id', targetUserId);
  if (error) throw error;
}

export async function getUserFollowCounts(targetUserId) {
  if (!targetUserId) throw new Error('Profile not found.');
  const [followers, following] = await Promise.all([
    supabase.from('follows').select('follower_id', { count: 'exact', head: true }).eq('following_id', targetUserId),
    supabase.from('follows').select('following_id', { count: 'exact', head: true }).eq('follower_id', targetUserId)
  ]);
  if (followers.error) throw followers.error;
  if (following.error) throw following.error;
  return { followers: Number(followers.count || 0), following: Number(following.count || 0) };
}

export async function getFriendHubProfile(targetUserId) {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  if (!authData.user?.id) throw new Error('Sign in to view profiles.');
  if (!targetUserId) throw new Error('Profile not found.');
  if (targetUserId !== authData.user.id) {
    // Visitor history is optional; a tracking outage must not prevent opening a profile.
    const { error: viewError } = await supabase.rpc('record_profile_view', { target_profile_id: targetUserId });
    if (viewError) console.warn('[FaceHUB] Profile visit recording skipped:', viewError.message || viewError);
  }
  const { data, error } = await supabase.from('profiles')
    .select('id, display_name, username, bio, avatar_url, cover_url, location, work, education, hometown, created_at')
    .eq('id', targetUserId).single();
  if (error) throw error;
  return data;
}

export async function loadFriendProfilePosts(targetUserId, limit = 30) {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  const currentUserId = authData.user?.id;
  if (!currentUserId) throw new Error('Sign in to view posts.');
  if (!targetUserId) throw new Error('Profile not found.');
  const safeLimit = Math.max(1, Math.min(Number(limit) || 30, 50));
  // Post RLS is authoritative; this query cannot expose posts the viewer cannot read.
  const { data: posts, error } = await supabase.from('posts')
    .select('id, author_id, body, visibility, created_at, post_media(id, storage_path, media_type, position), post_reactions(user_id, reaction), comments(id)')
    .eq('author_id', targetUserId).order('created_at', { ascending: false }).limit(safeLimit);
  if (error) throw error;
  return await Promise.all((posts || []).map(async post => {
    const mediaRows = [...(post.post_media || [])]
      .filter(item => !String(item.storage_path || '').endsWith('.thumbnail.jpg'))
      .sort((a, b) => a.position - b.position);
    const media = await Promise.all(mediaRows.map(async item => {
      const { data: signed, error: signedError } = await supabase.storage.from('facehub-media').createSignedUrl(item.storage_path, 3600);
      if (signedError) throw signedError;
      return { type: item.media_type, url: signed.signedUrl };
    }));
    const reactions = post.post_reactions || [];
    return { id: post.id, authorId: post.author_id, text: post.body || '', createdAt: post.created_at,
      time: new Date(post.created_at).toLocaleString(), visibility: post.visibility, media, likes: reactions.length,
      liked: reactions.some(item => item.user_id === currentUserId && item.reaction === 'like'),
      commentCount: (post.comments || []).length, isOwn: post.author_id === currentUserId };
  }));
}
export async function recordProfileView(profileId) {
  const targetId = String(profileId || '').trim();
  if (!targetId) throw new Error('Profile ID is missing.');
  const { error } = await supabase.rpc('record_profile_view', { target_profile_id: targetId });
  if (error) throw error;
}

export async function loadFriendProfileReposts(targetUserId, limit = 30) {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  if (!authData.user?.id) throw new Error('Sign in to view reposts.');
  if (!targetUserId) throw new Error('Profile not found.');
  const safeLimit = Math.max(1, Math.min(Number(limit) || 30, 50));
  // Scope to the profile being viewed, not the viewer. Source-post RLS remains authoritative.
  const [postResult, pageResult] = await Promise.all([
    supabase.from('post_reposts')
      .select('id, source_post_id, user_id, caption, created_at, source:posts!inner(id, author_id, body, visibility, post_media(id, storage_path, media_type, position))')
      .eq('user_id', targetUserId).order('created_at', { ascending: false }).limit(safeLimit),
    supabase.from('page_post_reposts')
      .select('id, source_post_id, user_id, caption, created_at, source:page_posts!inner(id, body, media_path, media_type, page:pages!inner(id, name))')
      .eq('user_id', targetUserId).is('target_page_id', null).order('created_at', { ascending: false }).limit(safeLimit)
  ]);
  if (postResult.error) throw postResult.error;
  if (pageResult.error) throw pageResult.error;
  const postRows = postResult.data || [], pageRows = pageResult.data || [];
  const authorIds = [...new Set(postRows.flatMap(row => [row.source?.author_id]).filter(Boolean))];
  const profiles = await loadOptionalProfiles(authorIds, 'Profile repost original author');
  const mediaPaths = [
    ...postRows.flatMap(row => (row.source?.post_media || []).map(media => media.storage_path)),
    ...pageRows.map(row => row.source?.media_path).filter(Boolean)
  ];
  const mediaUrls = await signedSocialMediaBatch(mediaPaths);
  const postCards = postRows.flatMap(row => {
    const source = row.source;
    if (!source) return [];
    const first = [...(source.post_media || [])].sort((a, b) => a.position - b.position)[0];
    const originalMedia = first ? { type: first.media_type, url: mediaUrls.get(first.storage_path) || null } : null;
    const originalAuthor = profiles.get(source.author_id);
    return [{ id: row.id, authorId: targetUserId, createdAt: row.created_at, text: row.caption || '', time: new Date(row.created_at).toLocaleString(), visibility: 'Repost', media: [], isOwn: false,
      repostOf: { author: originalAuthor?.display_name || 'FaceHUB member', text: source.body || '', media: originalMedia } }];
  });
  const pageCards = pageRows.flatMap(row => {
    const source = row.source;
    if (!source) return [];
    const originalMedia = source.media_path ? { type: source.media_type, url: mediaUrls.get(source.media_path) || null } : null;
    return [{ id: row.id, authorId: targetUserId, createdAt: row.created_at, text: row.caption || '', time: new Date(row.created_at).toLocaleString(), visibility: 'Page repost', media: [], isOwn: false,
      repostOf: { author: source.page?.name || 'Page', text: source.body || '', media: originalMedia } }];
  });
  return sortProfileReposts([...postCards, ...pageCards]).slice(0, safeLimit);
}


export async function getProfileViewSettings() {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  const userId = authData.user?.id;
  if (!userId) throw new Error('Sign in to manage profile privacy.');
  const { data, error } = await supabase.from('profile_view_settings')
    .select('history_enabled, share_visits').eq('user_id', userId).maybeSingle();
  if (error) throw error;
  return data || { history_enabled: false, share_visits: false };
}

const profileViewSettingsUpdates = new Map();

export async function updateProfileViewSettings(changes) {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  const userId = authData.user?.id;
  if (!userId) throw new Error('Sign in to manage profile privacy.');

  // Serialize rapid checkbox changes for this account. Without this queue,
  // two overlapping read/modify/upsert calls can overwrite each other's flag.
  const previous = profileViewSettingsUpdates.get(userId) || Promise.resolve();
  const pending = previous.catch(() => {}).then(async () => {
    const current = await getProfileViewSettings();
    const next = {
      user_id: userId,
      history_enabled: changes?.history_enabled ?? current.history_enabled,
      share_visits: changes?.share_visits ?? current.share_visits,
      updated_at: new Date().toISOString()
    };
    const { error } = await supabase.from('profile_view_settings').upsert(next, { onConflict: 'user_id' });
    if (error) throw error;
    return { history_enabled: next.history_enabled, share_visits: next.share_visits };
  });
  profileViewSettingsUpdates.set(userId, pending);
  try {
    return await pending;
  } finally {
    if (profileViewSettingsUpdates.get(userId) === pending) {
      profileViewSettingsUpdates.delete(userId);
    }
  }
}

export async function getProfileViewHistory() {
  const { data, error } = await supabase.from('profile_views')
    .select('viewer_id, last_viewed_at, view_count')
    .order('last_viewed_at', { ascending: false }).limit(200);
  if (error) throw error;
  const ids = [...new Set((data || []).map(row => row.viewer_id))];
  if (!ids.length) return [];
  const byId = await loadOptionalProfiles(ids, 'Profile view history', 'id, display_name, username, avatar_url');
  return (data || []).map(row => ({
    ...row,
    profile: byId.get(row.viewer_id) || {
      id: row.viewer_id, display_name: '', username: '', avatar_url: ''
    }
  }));
}

export async function clearProfileViewHistory() {
  const { error } = await supabase.rpc('clear_my_profile_view_history');
  if (error) throw error;
}

export async function restoreFriendRequest(requestId) {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  const userId = authData.user?.id;
  if (!userId) throw new Error('Sign in to undo this action.');
  const { data, error } = await supabase.from('friend_requests').update({ status: 'pending' })
    .eq('id', requestId).eq('recipient_id', userId)
    .in('status', ['accepted','declined'])
    .gt('responded_at', new Date(Date.now() - 10000).toISOString())
    .select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('The undo window has expired.');
}


// Affinity / Close Friends — all records are scoped to the authenticated account.
export async function loadAffinity() {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  const userId = authData.user?.id;
  if (!userId) throw new Error('Sign in to view Affinity.');
  const [familiarityResult, slotsResult, requestsResult] = await Promise.all([
    supabase.from('affinity_familiarity').select('friend_id, points').eq('owner_id', userId),
    supabase.from('affinity_slots').select('role, friend_id, created_at').eq('owner_id', userId),
    supabase.from('affinity_requests').select('id, sender_id, recipient_id, role, status, created_at')
      .or('sender_id.eq.' + userId + ',recipient_id.eq.' + userId).order('created_at', { ascending: false }).limit(100)
  ]);
  if (familiarityResult.error) throw familiarityResult.error;
  if (slotsResult.error) throw slotsResult.error;
  if (requestsResult.error) throw requestsResult.error;
  const ids = [...new Set([
    ...(familiarityResult.data || []).map(row => row.friend_id),
    ...(slotsResult.data || []).map(row => row.friend_id),
    ...(requestsResult.data || []).flatMap(row => [row.sender_id, row.recipient_id]).filter(id => id !== userId)
  ])];
  const byId = await loadOptionalProfiles(ids, 'Affinity member', 'id, display_name, username, avatar_url');
  const familiarity = (familiarityResult.data || []).map(row => ({
    friendId: row.friend_id, points: row.points, profile: byId.get(row.friend_id) || null
  }));
  const slots = (slotsResult.data || []).map(row => ({
    role: row.role, friendId: row.friend_id, createdAt: row.created_at, profile: byId.get(row.friend_id) || null
  }));
  const requests = (requestsResult.data || []).map(row => ({
    id: row.id, senderId: row.sender_id, recipientId: row.recipient_id,
    role: row.role, status: row.status, createdAt: row.created_at,
    profile: byId.get(row.sender_id === userId ? row.recipient_id : row.sender_id) || null,
    direction: row.sender_id === userId ? 'sent' : 'received'
  }));
  return { userId, familiarity, slots, requests };
}

export async function addAffinityPoints(friendId, eventType, sourceId) {
  const { data, error } = await supabase.rpc('add_affinity_points', {
    p_friend_id: friendId, p_event_type: eventType, p_source_id: sourceId
  });
  if (error) throw error;
  return Number(data || 0);
}

export async function sendAffinityRequest(friendId, role) {
  const { data, error } = await supabase.rpc('send_affinity_request', {
    p_recipient_id: friendId, p_role: role
  });
  if (error) throw error;
  return data;
}

export async function respondAffinityRequest(requestId, accept) {
  const { error } = await supabase.rpc('respond_affinity_request', {
    p_request_id: requestId, p_accept: !!accept
  });
  if (error) throw error;
}

export async function removeAffinitySlot(friendId) {
  const { error } = await supabase.rpc('remove_affinity_slot', { p_friend_id: friendId });
  if (error) throw error;
}