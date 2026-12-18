import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.120.1';

const config = window.FACEHUB_CONFIG || {};
if (!config.supabaseUrl || !config.supabasePublishableKey) {
  throw new Error('FaceHUB Supabase configuration is missing.');
}

export const supabase = createClient(config.supabaseUrl, config.supabasePublishableKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

export async function getSession() {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session;
}

export async function signUp({ email, password, displayName }) {
  const { data, error } = await supabase.auth.signUp({
    email: email.trim().toLowerCase(),
    password,
    options: {
        data: { display_name: displayName.trim() },
        emailRedirectTo: 'https://cedgroup-bot.github.io/FaceHUB/'
      }
  });
  if (error) throw error;
  if (data.user && data.session) await ensureProfile(data.user, displayName);
  return data;
}

export async function sendPasswordReset(email) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail) throw new Error('Enter your email address first.');
  const { error } = await supabase.auth.resetPasswordForEmail(normalizedEmail, {
    redirectTo: 'https://cedgroup-bot.github.io/FaceHUB/'
  });
  if (error) throw error;
  return true;
}

export async function signIn({ email, password }) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(), password
  });
  if (error) throw error;
  return data;
}

export async function signOut() {
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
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
    .select('id, display_name, bio, avatar_url, cover_url, location, website, work, education, hometown, relationship, status_note, created_at')
    .eq('id', userId).maybeSingle();
  if (error) throw error;
  return data;
}

export async function loadFeed({ limit = 30, before = null } = {}) {
  const { data: currentUserData, error: currentUserError } = await supabase.auth.getUser();
  if (currentUserError) throw currentUserError;
  const currentUserId = currentUserData.user?.id;
  if (!currentUserId) throw new Error('Sign in to load the Feed.');

  let query = supabase.from('posts')
    .select('id, author_id, body, visibility, created_at, post_media(id, storage_path, media_type, mime_type, position), post_reactions(user_id, reaction), bookmarks(user_id), comments(id)')
    .order('created_at', { ascending: false }).limit(limit);
  if (before) query = query.lt('created_at', before);
  let pageQuery = supabase.from('page_posts')
    .select('id, page_id, body, media_path, media_type, created_at, pinned, pages(name, avatar_path), page_post_reactions(user_id), page_post_comments(id)')
    .order('created_at', { ascending: false }).limit(limit);
  if (before) pageQuery = pageQuery.lt('created_at', before);
  const [{ data: posts, error }, { data: pagePosts, error: pageError }] = await Promise.all([query, pageQuery]);
  if (error) throw error;
  if (pageError) throw pageError;

  const personalPosts = posts || [];
  const pageRows = pagePosts || [];
  const authorIds = [...new Set(personalPosts.map(post => post.author_id))];
  const [{ data: profiles, error: profileError }, { data: follows, error: followsError }] = await Promise.all([
    authorIds.length ? supabase.from('profiles').select('id, display_name, avatar_url').in('id', authorIds) : Promise.resolve({ data: [], error: null }),
    supabase.from('follows').select('following_id').eq('follower_id', currentUserId)
  ]);
  if (profileError) throw profileError;
  if (followsError) throw followsError;
  const profileById = new Map((profiles || []).map(profile => [profile.id, profile]));
  const followingIds = new Set((follows || []).map(row => row.following_id));

  const mappedPersonal = await Promise.all(personalPosts.map(async post => {
    const author = profileById.get(post.author_id);
    const firstMedia = (post.post_media || []).sort((a,b) => a.position - b.position)[0];
    let media = null;
    if (firstMedia) {
      const { data: signed, error: signedError } = await supabase.storage.from('facehub-media').createSignedUrl(firstMedia.storage_path, 3600);
      if (signedError) throw signedError;
      media = { type: firstMedia.media_type, url: signed.signedUrl, storagePath: firstMedia.storage_path };
    }
    const reactions = post.post_reactions || [];
    return {
      id: post.id, author: author?.display_name || 'FaceHUB member', avatar: author?.avatar_url || '',
      time: new Date(post.created_at).toLocaleString(), createdAt: post.created_at, text: post.body, media,
      likes: reactions.length, liked: reactions.some(reaction => reaction.user_id === currentUserId),
      shares: 0, reposts: 0, bookmarked: (post.bookmarks || []).some(bookmark => bookmark.user_id === currentUserId),
      isOwn: post.author_id === currentUserId, comments: post.comments || [], visibility: post.visibility,
      authorId: post.author_id, followed: followingIds.has(post.author_id), isPagePost: false
    };
  }));

  const mappedPagePosts = await Promise.all(pageRows.map(async post => {
    const page = Array.isArray(post.pages) ? post.pages[0] : post.pages;
    let media = null;
    if (post.media_path) {
      const { data: signed, error: signedError } = await supabase.storage.from('facehub-media').createSignedUrl(post.media_path, 3600);
      if (signedError) throw signedError;
      media = { type: post.media_type || 'image', url: signed.signedUrl, storagePath: post.media_path };
    }
    let avatar = '';
    if (page?.avatar_path) {
      const { data: signedAvatar } = await supabase.storage.from('facehub-media').createSignedUrl(page.avatar_path, 3600);
      avatar = signedAvatar?.signedUrl || '';
    }
    return {
      id: 'page:' + post.id, sourcePostId: post.id, author: page?.name || 'FaceHUB Page', avatar,
      time: new Date(post.created_at).toLocaleString(), createdAt: post.created_at, text: post.body || '', media,
      likes: (post.page_post_reactions || []).length, liked: (post.page_post_reactions || []).some(row => row.user_id === currentUserId), shares: 0, reposts: 0, bookmarked: false, isOwn: false, comments: post.page_post_comments || [],
      authorPageId: post.page_id, isPagePost: true, pinned: !!post.pinned
    };
  }));

  return [...mappedPersonal, ...mappedPagePosts]
    .sort((a,b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
    .slice(0, limit);
}

export async function createPost({ body = '', visibility = 'public', files = [] } = {}) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) throw new Error('Sign in before publishing.');
  if (!Array.isArray(files)) throw new Error('Invalid post media selection.');
  const allowedVisibility = ['public', 'followers', 'private'];
  const safeVisibility = allowedVisibility.includes(visibility) ? visibility : 'public';

  const { data: post, error } = await supabase.from('posts')
    .insert({ author_id: user.id, body: String(body || '').trim(), visibility: safeVisibility }).select().single();
  if (error) throw error;

  const uploadedPaths = [];
  try {
    for (let position = 0; position < files.length; position++) {
      const file = files[position];
      if (!file || (!file.type?.startsWith('image/') && !file.type?.startsWith('video/'))) {
        throw new Error('Choose a valid photo or video.');
      }
      const safeName = String(file.name || 'post-media').replace(/[^a-zA-Z0-9._-]/g, '_');
      const path = `${user.id}/posts/${post.id}/${crypto.randomUUID()}-${safeName}`;
      const upload = await supabase.storage.from('facehub-media').upload(path, file, {
        contentType: file.type || 'application/octet-stream', upsert: false
      });
      if (upload.error) throw upload.error;
      uploadedPaths.push(path);

      const mediaInsert = await supabase.from('post_media').insert({
        post_id: post.id, owner_id: user.id, storage_path: path,
        media_type: file.type.startsWith('video/') ? 'video' : 'image',
        mime_type: file.type, byte_size: file.size, position
      });
      if (mediaInsert.error) throw mediaInsert.error;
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


export async function togglePostReaction(postId, reaction = 'like') {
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
    const removed = await supabase.from('post_reactions').delete().eq('post_id', postId).eq('user_id', userId);
    if (removed.error) throw removed.error;
  }
  const inserted = await supabase.from('post_reactions').insert({ post_id: postId, user_id: userId, reaction });
  if (inserted.error) throw inserted.error;
  return true;
}

export async function togglePagePostReaction(pagePostId, reaction = 'like') {
  const user = await currentFaceHubUser();
  const { data: existing, error } = await supabase.from('page_post_reactions')
    .select('reaction').eq('page_post_id', pagePostId).eq('user_id', user.id).maybeSingle();
  if (error) throw error;
  if (existing?.reaction === reaction) {
    const removed = await supabase.from('page_post_reactions').delete()
      .eq('page_post_id', pagePostId).eq('user_id', user.id);
    if (removed.error) throw removed.error;
    return false;
  }
  const { error: saveError } = await supabase.from('page_post_reactions').upsert({
    page_post_id: pagePostId, user_id: user.id, reaction
  }, { onConflict: 'page_post_id,user_id' });
  if (saveError) throw saveError;
  return true;
}

export async function addPagePostComment(pagePostId, body) {
  const user = await currentFaceHubUser();
  const text = String(body || '').trim();
  if (!text || text.length > 5000) throw new Error('Comment must be between 1 and 5,000 characters.');
  const { data, error } = await supabase.from('page_post_comments')
    .insert({ page_post_id: pagePostId, author_id: user.id, body: text }).select().single();
  if (error) throw error;
  return data;
}

export async function loadPagePostComments(pagePostId) {
  const { data: comments, error } = await supabase.from('page_post_comments')
    .select('id, author_id, body, created_at').eq('page_post_id', pagePostId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  const authorIds = [...new Set((comments || []).map(comment => comment.author_id))];
  if (!authorIds.length) return [];
  const { data: profiles, error: profileError } = await supabase.from('profiles')
    .select('id, display_name, avatar_url').in('id', authorIds);
  if (profileError) throw profileError;
  const byId = new Map((profiles || []).map(profile => [profile.id, profile]));
  return (comments || []).map(comment => ({
    ...comment, author: byId.get(comment.author_id)?.display_name || 'FaceHUB member',
    avatar: byId.get(comment.author_id)?.avatar_url || ''
  }));
}

export async function addComment(postId, body) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!userData.user) throw new Error('Sign in before commenting.');
  const { data, error } = await supabase.from('comments')
    .insert({ post_id: postId, author_id: userData.user.id, body: body.trim() })
    .select().single();
  if (error) throw error;
  return data;
}

export async function loadComments(postId) {
  const { data: comments, error } = await supabase.from('comments')
    .select('id, author_id, body, created_at').eq('post_id', postId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  const ids = [...new Set((comments || []).map(item => item.author_id))];
  if (!ids.length) return [];
  const { data: profiles, error: profileError } = await supabase.from('profiles')
    .select('id, display_name, avatar_url').in('id', ids);
  if (profileError) throw profileError;
  const byId = new Map((profiles || []).map(profile => [profile.id, profile]));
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

export async function searchProfiles(searchText, limit = 20) {
  const term = searchText.trim();
  if (!term) return [];
  const { data, error } = await supabase.from('profiles')
    .select('id, display_name, bio, avatar_url')
    .ilike('display_name', `%${term}%`).limit(limit);
  if (error) throw error;
  return data || [];
}

export async function loadStories() {
  const { data: stories, error } = await supabase.from('stories')
    .select('id, user_id, media_path, caption, created_at, expires_at')
    .gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false });
  if (error) throw error;
  const ids = [...new Set((stories || []).map(story => story.user_id))];
  if (!ids.length) return [];
  const { data: profiles, error: profileError } = await supabase.from('profiles')
    .select('id, display_name, avatar_url').in('id', ids);
  if (profileError) throw profileError;
  const byId = new Map((profiles || []).map(profile => [profile.id, profile]));
  return await Promise.all(stories.map(async story => {
    const { data: signed, error: signedError } = await supabase.storage
      .from('facehub-media').createSignedUrl(story.media_path, 3600);
    if (signedError) throw signedError;
    const profile = byId.get(story.user_id);
    return {
      id: story.id, userId: story.user_id, author: profile?.display_name || 'FaceHUB member',
      avatar: profile?.avatar_url || '', time: new Date(story.created_at).toLocaleString(),
      media: { type: /\.(mp4|webm|mov)$/i.test(story.media_path) ? 'video' : 'image', url: signed.signedUrl }, caption: story.caption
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
  const { error: deleteError } = await supabase.from('stories').delete()
    .eq('id', story.id).eq('user_id', user.id);
  if (deleteError) throw new Error(`Could not delete story: ${deleteError.message}`);
  if (story.media_path) {
    const { error: storageError } = await supabase.storage.from('facehub-media').remove([story.media_path]);
    if (storageError) console.warn('[FaceHUB] Story deleted but media cleanup failed:', storageError.message);
  }
  return true;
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
  if (visibility === 'custom') throw new Error('Choose at least one person for the custom audience before sharing.');
  const safeName = String(file.name || 'story-media').replace(/[^a-zA-Z0-9._-]/g, '_');
  const path = `${user.id}/stories/${crypto.randomUUID()}-${safeName}`;
  const upload = await supabase.storage.from('facehub-media').upload(path, file, {
    contentType: file.type || 'application/octet-stream', upsert: false
  });
  if (upload.error) throw new Error(`Story photo upload failed: ${upload.error.message}`);
  const { error } = await supabase.from('stories').insert({
    user_id: user.id, media_path: path, caption: String(caption || '').trim(),
    media_type: file.type.startsWith('video/') ? 'video' : 'image',
    visibility,
    expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
  });
  if (error) {
    await supabase.storage.from('facehub-media').remove([path]);
    throw new Error(`Story record could not be saved: ${error.message}`);
  }
  // Do not request INSERT ... RETURNING here. The Stories tray is reloaded
  // separately after this insert, avoiding a SELECT-policy check in the
  // same insert transaction.
  return { media_path: path };
}

export async function loadNotifications(limit = 30) {
  const { data, error } = await supabase.from('notifications')
    .select('id, actor_id, kind, entity_type, entity_id, body, read_at, created_at')
    .order('created_at', { ascending: false }).limit(limit);
  if (error) throw error;
  const actorIds = [...new Set((data || []).map(item => item.actor_id).filter(Boolean))];
  const { data: profiles, error: profileError } = actorIds.length
    ? await supabase.from('profiles').select('id, display_name, avatar_url').in('id', actorIds)
    : { data: [], error: null };
  if (profileError) throw profileError;
  const byId = new Map((profiles || []).map(profile => [profile.id, profile]));
  return (data || []).map(item => ({
    ...item, actor: byId.get(item.actor_id)?.display_name || 'FaceHUB',
    read: !!item.read_at, time: new Date(item.created_at).toLocaleString()
  }));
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
  const ids = [...new Set([user.id, ...memberIds])];
  const { data: conversation, error } = await supabase.from('conversations').insert({
    kind: ids.length > 2 ? 'group' : 'direct', title: title || null, created_by: user.id
  }).select().single();
  if (error) throw error;
  const membership = await supabase.from('conversation_members').insert(ids.map(id => ({
    conversation_id: conversation.id, user_id: id, role: id === user.id ? 'owner' : 'member'
  })));
  if (membership.error) {
    await supabase.from('conversations').delete().eq('id', conversation.id);
    throw membership.error;
  }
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
  const { data: profiles, error: profilesError } = await supabase.from('profiles')
    .select('id, display_name, avatar_url').in('id', userIds);
  if (profilesError) throw profilesError;
  const byId = new Map((profiles || []).map(profile => [profile.id, profile]));
  return (conversations || []).map(conversation => ({
    ...conversation,
    members: (memberships || []).filter(row => row.conversation_id === conversation.id)
      .map(row => byId.get(row.user_id)).filter(Boolean)
  }));
}

export async function loadMessages(conversationId, limit = 100) {
  const { data: currentUserData, error: currentUserError } = await supabase.auth.getUser();
  if (currentUserError) throw currentUserError;
  const currentUserId = currentUserData.user?.id;
  const { data: messages, error } = await supabase.from('messages')
    .select('id, conversation_id, sender_id, body, media_path, created_at')
    .eq('conversation_id', conversationId).order('created_at', { ascending: true }).limit(limit);
  if (error) throw error;
  const ids = [...new Set((messages || []).map(message => message.sender_id))];
  const { data: profiles, error: profilesError } = ids.length
    ? await supabase.from('profiles').select('id, display_name, avatar_url').in('id', ids)
    : { data: [], error: null };
  if (profilesError) throw profilesError;
  const byId = new Map((profiles || []).map(profile => [profile.id, profile]));
  return await Promise.all((messages || []).map(async message => {
    let mediaUrl = null;
    if (message.media_path) {
      const { data: signed, error: signedError } = await supabase.storage
        .from('facehub-media').createSignedUrl(message.media_path, 3600);
      if (signedError) throw signedError;
      mediaUrl = signed.signedUrl;
    }
    return {
      ...message, author: byId.get(message.sender_id)?.display_name || 'FaceHUB member',
      mediaUrl, from: message.sender_id === currentUserId ? 'me' : 'them'
    };
  }));
}

export async function sendMessage(conversationId, body, file = null) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) throw new Error('Sign in before sending messages.');
  let mediaPath = null;
  if (file) {
    mediaPath = `${user.id}/messages/${conversationId}/${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const upload = await supabase.storage.from('facehub-media').upload(mediaPath, file, {
      contentType: file.type || 'application/octet-stream', upsert: false
    });
    if (upload.error) throw upload.error;
  }
  const { data, error } = await supabase.from('messages').insert({
    conversation_id: conversationId, sender_id: user.id, body: body.trim(), media_path: mediaPath
  }).select().single();
  if (error) {
    if (mediaPath) await supabase.storage.from('facehub-media').remove([mediaPath]);
    throw error;
  }
  return data;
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

  const { error: deleteError } = await supabase.from('posts').delete()
    .eq('id', post.id).eq('author_id', user.id);
  if (deleteError) throw deleteError;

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
  const allowed = ['display_name','bio','avatar_url','cover_url','location','website','work','education','hometown','relationship','status_note'];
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
  if (!file.type.startsWith('image/')) throw new Error('Choose an image file.');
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

async function signedSocialMedia(path) {
  if (!path) return null;
  const { data, error } = await supabase.storage.from('facehub-media').createSignedUrl(path, 3600);
  if (error) throw error;
  return data.signedUrl;
}

export async function createPage(name, description = '', options = {}) {
  const user = await currentFaceHubUser();
  const cleanName = String(name || '').trim();
  if (cleanName.length < 2 || cleanName.length > 100) throw new Error('Page name must be 2–100 characters.');
  const category = String(options.category || 'Community').trim();
  const ctaType = ['Follow','Message','Learn More','Shop Now','Call Now'].includes(options.ctaType) ? options.ctaType : 'Follow';
  const ctaLabel = String(options.ctaLabel || '').trim().slice(0, 40);
  const ctaUrl = String(options.ctaUrl || '').trim().slice(0, 500);
  if (ctaUrl && !/^https:\/\//i.test(ctaUrl) && !/^tel:/i.test(ctaUrl) && !/^mailto:/i.test(ctaUrl)) throw new Error('CTA link must start with https://, tel:, or mailto:.');
  const { data: page, error } = await supabase.from('pages').insert({ created_by: user.id, name: cleanName, description: String(description || '').trim(), category, cta_type: ctaType, cta_label: ctaLabel, cta_url: ctaUrl }).select('id').single();
  if (error) throw error;
  const member = await supabase.from('page_members').insert({ page_id: page.id, user_id: user.id, role: 'owner' });
  if (member.error) { await supabase.from('pages').delete().eq('id', page.id); throw member.error; }
  return page.id;
}

export async function loadPageDashboard(pageId = null) {
  const user = await currentFaceHubUser();
  const { data: memberships, error: memberListError } = await supabase.from('page_members')
    .select('page_id, role').eq('user_id', user.id);
  if (memberListError) throw memberListError;
  const membershipRows = memberships || [];
  const managedIds = membershipRows.map(item => item.page_id).filter(Boolean);
  const { data: managedPages, error: listError } = managedIds.length
    ? await supabase.from('pages').select('id, name').in('id', managedIds).order('created_at', { ascending: true })
    : { data: [], error: null };
  if (listError) throw listError;
  const requestedId = pageId || managedPages?.[0]?.id || null;
  if (!requestedId || !managedIds.includes(requestedId)) {
    return { id: null, ownedPages: managedPages || [], name: '', bio: '', themeColor: '#1877F2', followers: 0, reach: [], roles: [], posts: [], isFollowing: false, role: '' };
  }
  const membership = membershipRows.find(item => item.page_id === requestedId);
  const { data: page, error } = await supabase.from('pages')
    .select('id, created_by, name, description, category, cta_type, cta_label, cta_url, theme_color, follower_count, avatar_path, cover_path, created_at')
    .eq('id', requestedId).maybeSingle();
  if (error) throw error;
  if (!page) throw new Error('This Page no longer exists or you no longer have access.');
  const [{ data: posts, error: postsError }, { data: followed, error: followedError }] = await Promise.all([
    supabase.from('page_posts').select('id, body, media_path, media_type, pinned, created_at, page_post_reactions(user_id), page_post_comments(id)')
      .eq('page_id', page.id).order('pinned', { ascending: false }).order('created_at', { ascending: false }).limit(50),
    supabase.from('page_followers').select('page_id').eq('page_id', page.id).eq('user_id', user.id).maybeSingle()
  ]);
  if (postsError) throw postsError;
  if (followedError) throw followedError;
  const mappedPosts = await Promise.all((posts || []).map(async post => ({
    id: post.id, sourcePostId: post.id, text: post.body || '', pinned: !!post.pinned,
    time: new Date(post.created_at).toLocaleString(), createdAt: post.created_at, reposts: 0, bookmarked: false,
    likes: (post.page_post_reactions || []).length,
    liked: (post.page_post_reactions || []).some(row => row.user_id === user.id),
    comments: post.page_post_comments || [], commentsCount: (post.page_post_comments || []).length,
    media: post.media_path ? {
      type: post.media_type, url: await signedSocialMedia(post.media_path), storagePath: post.media_path
    } : null
  })));
  return {
    id: page.id, createdBy: page.created_by, ownedPages: managedPages || [], name: page.name, bio: page.description || '', category: page.category || 'Community', ctaType: page.cta_type || 'Follow', ctaLabel: page.cta_label || '', ctaUrl: page.cta_url || '', themeColor: page.theme_color || '#1877F2',
    avatar: page.avatar_path ? await signedSocialMedia(page.avatar_path) : '', cover: page.cover_path ? await signedSocialMedia(page.cover_path) : '',
    followers: page.follower_count || 0, reach: [0,0,0,0,0,0,0],
    roles: [{ name: page.created_by === user.id ? (user.email || 'You') : (user.email || 'You'), role: membership?.role || 'member' }],
    role: membership?.role || 'member', posts: mappedPosts, isFollowing: !!followed,
    createdAt: page.created_at
  };
}

async function requirePageRole(pageId, allowedRoles = ['owner','admin','editor']) {
  const user = await currentFaceHubUser();
  if (!pageId) throw new Error('Page ID is required.');
  const { data: membership, error } = await supabase.from('page_members')
    .select('role').eq('page_id', pageId).eq('user_id', user.id).maybeSingle();
  if (error) throw error;
  if (!membership || !allowedRoles.includes(membership.role)) {
    throw new Error('You do not have permission to manage this Page.');
  }
  return user;
}

export async function createPagePost(pageId, body, file = null) {
  const user = await requirePageRole(pageId, ['owner','admin','editor']);
  const media = await uploadSocialMedia(user, 'pages', pageId, file);
  const { data, error } = await supabase.from('page_posts').insert({
    page_id: pageId, author_id: user.id, body: body.trim(),
    media_path: media.path, media_type: media.type
  }).select().single();
  if (error) {
    if (media.path) await supabase.storage.from('facehub-media').remove([media.path]);
    throw error;
  }
  return data;
}

export async function updatePageSettings(pageId, fields) {
  await requirePageRole(pageId, ['owner','admin']);
  const patch = {};
  if (typeof fields.name === 'string') patch.name = fields.name.trim();
  if (typeof fields.description === 'string') patch.description = fields.description.trim();
  if (typeof fields.themeColor === 'string' && /^#[0-9a-f]{6}$/i.test(fields.themeColor)) patch.theme_color = fields.themeColor;
  if (typeof fields.category === 'string') patch.category = fields.category.trim().slice(0,60);
  if (['Follow','Message','Learn More','Shop Now','Call Now'].includes(fields.ctaType)) patch.cta_type = fields.ctaType;
  if (typeof fields.ctaLabel === 'string') patch.cta_label = fields.ctaLabel.trim().slice(0,40);
  if (typeof fields.ctaUrl === 'string') {
    const value = fields.ctaUrl.trim().slice(0,500);
    if (value && !/^https:\/\//i.test(value) && !/^tel:/i.test(value) && !/^mailto:/i.test(value)) throw new Error('CTA link must start with https://, tel:, or mailto:.');
    patch.cta_url = value;
  }
  const { data, error } = await supabase.from('pages').update(patch)
    .eq('id', pageId).select('id, name, description, category, cta_type, cta_label, cta_url, theme_color, follower_count').single();
  if (error) throw error;
  return data;
}

export async function uploadPageBranding(pageId, file, kind = 'avatar') {
  const user = await requirePageRole(pageId, ['owner','admin']);
  if (!file || !file.type.startsWith('image/')) throw new Error('Choose an image file.');
  if (!['avatar','cover'].includes(kind)) throw new Error('Invalid Page image type.');
  const media = await uploadSocialMedia(user, 'page-branding', pageId, file);
  const field = kind === 'cover' ? 'cover_path' : 'avatar_path';
  const { error } = await supabase.from('pages').update({ [field]: media.path })
    .eq('id', pageId).select('id').single();
  if (error) { await supabase.storage.from('facehub-media').remove([media.path]); throw error; }
  return await signedSocialMedia(media.path);
}

export async function setPagePostPinned(postId, pinned) {
  const { data: post, error: findError } = await supabase.from('page_posts').select('page_id').eq('id', postId).maybeSingle();
  if (findError) throw findError;
  if (!post) throw new Error('Page post not found.');
  await requirePageRole(post.page_id, ['owner','admin','editor']);
  if (pinned) {
    const { error: clearError } = await supabase.from('page_posts').update({ pinned: false }).eq('page_id', post.page_id);
    if (clearError) throw clearError;
  }
  const { error } = await supabase.from('page_posts').update({ pinned: !!pinned }).eq('id', postId).eq('page_id', post.page_id);
  if (error) throw error;
}

export async function deletePagePost(postId) {
  const { data: post, error: findError } = await supabase.from('page_posts').select('id, page_id, media_path').eq('id', postId).maybeSingle();
  if (findError) throw findError;
  if (!post) throw new Error('Page post not found.');
  await requirePageRole(post.page_id, ['owner','admin','editor']);
  const { error } = await supabase.from('page_posts').delete().eq('id', postId).eq('page_id', post.page_id);
  if (error) throw error;
  if (post.media_path) {
    const { error: storageError } = await supabase.storage.from('facehub-media').remove([post.media_path]);
    if (storageError) console.warn('[FaceHUB] Page post deleted but media cleanup failed:', storageError.message);
  }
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

export async function createChannel(name, description = '', isPublic = true) {
  const user = await currentFaceHubUser();
  const cleanName = String(name || '').trim();
  if (cleanName.length < 2 || cleanName.length > 100) throw new Error('Channel name must be 2–100 characters.');
  const { data: channel, error } = await supabase.from('channels').insert({ created_by: user.id, name: cleanName, description: String(description || '').trim(), is_public: !!isPublic }).select('id').single();
  if (error) throw error;
  const handle = `fh_${channel.id.replace(/-/g, '').slice(0, 12)}`;
  const updated = await supabase.from('channels').update({ handle }).eq('id', channel.id);
  if (updated.error) { await supabase.from('channels').delete().eq('id', channel.id); throw updated.error; }
  const member = await supabase.from('channel_members').insert({ channel_id: channel.id, user_id: user.id, role: 'owner' });
  if (member.error) { await supabase.from('channels').delete().eq('id', channel.id); throw member.error; }
  return channel.id;
}

export async function loadChannelDashboard(channelId = null) {
  const user = await currentFaceHubUser();
  const { data: ownedChannels, error: listError } = await supabase.from('channels').select('id, name').eq('created_by', user.id).order('created_at', { ascending: true });
  if (listError) throw listError;
  const requestedChannelId = channelId || (ownedChannels || [])[0]?.id || '00000000-0000-0000-0000-000000000000';
  let { data: channel, error } = await supabase.from('channels').select('id, created_by, name, description, is_public, handle, subscriber_count, created_at')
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
  if (!membership) {
    if (!channel.is_public) throw new Error('This is a private Channel. You must be invited to join.');
    const added = await supabase.from('channel_members').insert({ channel_id: channel.id, user_id: user.id, role: 'subscriber' });
    if (added.error && added.error.code !== '23505') throw added.error;
  }
  const authorIds = [...new Set((messages || []).map(message => message.author_id))];
  const { data: authorProfiles, error: authorProfilesError } = authorIds.length
    ? await supabase.from('profiles').select('id, display_name').in('id', authorIds)
    : { data: [], error: null };
  if (authorProfilesError) throw authorProfilesError;
  const authorById = new Map((authorProfiles || []).map(profile => [profile.id, profile.display_name]));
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
      type: message.media_type, url: await signedSocialMedia(message.media_path), storagePath: message.media_path
    } : null
  })));
  return {
    id: channel.id, ownedChannels: ownedChannels || [], name: channel.name, handle: channel.handle || channel.id,
    description: channel.description, isPublic: channel.is_public,
    subscribers: [{ name: user.email || 'You', role: membership?.role || 'owner' }],
    subscriberCount: channel.subscriber_count || 0, messages: mapped,
    signMessages: true, silentDefault: false, role: membership?.role || 'owner'
  };
}

export async function updateChannelSettings(channelId, fields) {
  const patch = {};
  if (typeof fields.name === 'string') patch.name = fields.name.trim();
  if (typeof fields.description === 'string') patch.description = fields.description.trim();
  if (typeof fields.isPublic === 'boolean') patch.is_public = fields.isPublic;
  const { data, error } = await supabase.from('channels').update(patch)
    .eq('id', channelId).select('id, name, description, is_public, handle, subscriber_count').single();
  if (error) throw error;
  return data;
}

export async function sendChannelBroadcast(channelId, body, file = null, { signed = true, silent = false } = {}) {
  const user = await currentFaceHubUser();
  const media = await uploadSocialMedia(user, 'channels', channelId, file);
  const { data, error } = await supabase.from('channel_messages').insert({
    channel_id: channelId, author_id: user.id, body: body.trim(),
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
  const pollOptions = options.map(text => ({ text, votes: 0 }));
  const { data, error } = await supabase.from('channel_messages').insert({
    channel_id: channelId, author_id: user.id, body: question,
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
  const { error } = await supabase.from('channel_messages').delete().eq('id', messageId);
  if (error) throw error;
}

export function watchAuth(callback) {
  return supabase.auth.onAuthStateChange((event, session) => callback(event, session));
}
