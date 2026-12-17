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
    options: { data: { display_name: displayName.trim() } }
  });
  if (error) throw error;
  if (data.user && data.session) await ensureProfile(data.user, displayName);
  return data;
}

export async function signIn({ email, password }) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(), password
  });
  if (error) throw error;
  await ensureProfile(data.user);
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
    .select('id, display_name, bio, avatar_url, cover_url, location, website, created_at')
    .eq('id', userId).maybeSingle();
  if (error) throw error;
  return data;
}

export async function loadFeed({ limit = 30, before = null } = {}) {
  let query = supabase.from('posts')
    .select('id, author_id, body, visibility, created_at, post_media(id, storage_path, media_type, mime_type, position), post_reactions(user_id, reaction), bookmarks(user_id), comments(id)')
    .order('created_at', { ascending: false }).limit(limit);
  if (before) query = query.lt('created_at', before);
  const { data: posts, error } = await query;
  if (error) throw error;
  if (!posts?.length) return [];
  const { data: currentUserData, error: currentUserError } = await supabase.auth.getUser();
  if (currentUserError) throw currentUserError;
  const currentUserId = currentUserData.user?.id;

  const authorIds = [...new Set(posts.map(post => post.author_id))];
  const [{ data: profiles, error: profileError }, { data: follows, error: followsError }] = await Promise.all([
    supabase.from('profiles').select('id, display_name, avatar_url').in('id', authorIds),
    supabase.from('follows').select('following_id').eq('follower_id', currentUserId)
  ]);
  if (profileError) throw profileError;
  if (followsError) throw followsError;
  const profileById = new Map((profiles || []).map(profile => [profile.id, profile]));
  const followingIds = new Set((follows || []).map(row => row.following_id));

  return await Promise.all(posts.map(async post => {
    const author = profileById.get(post.author_id);
    const firstMedia = (post.post_media || []).sort((a,b) => a.position - b.position)[0];
    let media = null;
    if (firstMedia) {
      const { data: signed, error: signedError } = await supabase.storage
        .from('facehub-media').createSignedUrl(firstMedia.storage_path, 3600);
      if (signedError) throw signedError;
      media = { type: firstMedia.media_type, url: signed.signedUrl, storagePath: firstMedia.storage_path };
    }
    const reactions = post.post_reactions || [];
    return {
      id: post.id,
      author: author?.display_name || 'FaceHUB member',
      avatar: author?.avatar_url || '',
      time: new Date(post.created_at).toLocaleString(),
      text: post.body,
      media,
      likes: reactions.length,
      liked: reactions.some(reaction => reaction.user_id === currentUserId),
      shares: 0,
      reposts: 0,
      bookmarked: (post.bookmarks || []).some(bookmark => bookmark.user_id === currentUserId),
      isOwn: false,
      comments: post.comments || [],
      visibility: post.visibility,
      authorId: post.author_id,
      followed: followingIds.has(post.author_id)
    };
  }));
}

export async function createPost({ body = '', visibility = 'public', files = [] } = {}) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) throw new Error('Sign in before publishing.');

  const { data: post, error } = await supabase.from('posts')
    .insert({ author_id: user.id, body, visibility }).select().single();
  if (error) throw error;

  try {
    for (let position = 0; position < files.length; position++) {
      const file = files[position];
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const path = `${user.id}/posts/${post.id}/${crypto.randomUUID()}-${safeName}`;
      const upload = await supabase.storage.from('facehub-media').upload(path, file, {
        contentType: file.type || 'application/octet-stream', upsert: false
      });
      if (upload.error) throw upload.error;
      const mediaType = file.type.startsWith('video/') ? 'video' : 'image';
      const mediaInsert = await supabase.from('post_media').insert({
        post_id: post.id, owner_id: user.id, storage_path: path,
        media_type: mediaType, mime_type: file.type, byte_size: file.size, position
      });
      if (mediaInsert.error) throw mediaInsert.error;
    }
  } catch (uploadError) {
    await supabase.from('posts').delete().eq('id', post.id);
    throw uploadError;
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
      id: story.id, author: profile?.display_name || 'FaceHUB member',
      avatar: profile?.avatar_url || '', time: new Date(story.created_at).toLocaleString(),
      media: { type: /\.(mp4|webm|mov)$/i.test(story.media_path) ? 'video' : 'image', url: signed.signedUrl }, caption: story.caption
    };
  }));
}

export async function createStory(file, caption = '') {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) throw new Error('Sign in before posting a story.');
  const path = `${user.id}/stories/${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  const upload = await supabase.storage.from('facehub-media').upload(path, file, {
    contentType: file.type || 'application/octet-stream', upsert: false
  });
  if (upload.error) throw upload.error;
  const { data, error } = await supabase.from('stories').insert({
    user_id: user.id, media_path: path, caption
  }).select().single();
  if (error) {
    await supabase.storage.from('facehub-media').remove([path]);
    throw error;
  }
  return data;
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
  const { error } = await supabase.from('posts').delete().eq('id', postId);
  if (error) throw error;
}

export async function updateProfile(fields) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) throw new Error('Sign in before editing your profile.');
  const allowed = ['display_name','bio','avatar_url','cover_url','location','website'];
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

export function watchAuth(callback) {
  return supabase.auth.onAuthStateChange((event, session) => callback(event, session));
}
