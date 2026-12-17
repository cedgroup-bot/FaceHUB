import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.120.1';

const config = window.FACEHUB_CONFIG || {};
if (!config.supabaseUrl || !config.supabasePublishableKey) {
  throw new Error('FaceHUB Supabase configuration is missing.');
}

export const supabase = createClient(config.supabaseUrl, config.supabasePublishableKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true
  }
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
    email: email.trim().toLowerCase(),
    password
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
  const displayName = fallbackName || user.user_metadata?.display_name || user.email?.split('@')[0] || 'FaceHUB member';
  const { data, error } = await supabase.from('profiles').upsert({
    id: user.id,
    display_name: displayName
  }, { onConflict: 'id' }).select().single();
  if (error) throw error;
  return data;
}

export async function loadFeed({ limit = 30, before = null } = {}) {
  let query = supabase.from('posts')
    .select('id, author_id, body, visibility, created_at, profiles!posts_author_id_fkey(id, display_name, avatar_url), post_media(id, storage_path, media_type, mime_type, position)')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (before) query = query.lt('created_at', before);
  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

export async function createPost({ body = '', visibility = 'public', files = [] } = {}) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  const user = userData.user;
  if (!user) throw new Error('Sign in before publishing.');

  const { data: post, error } = await supabase.from('posts')
    .insert({ author_id: user.id, body, visibility })
    .select().single();
  if (error) throw error;

  try {
    for (let position = 0; position < files.length; position++) {
      const file = files[position];
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const path = `${user.id}/posts/${post.id}/${crypto.randomUUID()}-${safeName}`;
      const upload = await supabase.storage.from('facehub-media').upload(path, file, {
        contentType: file.type || 'application/octet-stream',
        upsert: false
      });
      if (upload.error) throw upload.error;
      const mediaType = file.type.startsWith('video/') ? 'video' : 'image';
      const mediaInsert = await supabase.from('post_media').insert({
        post_id: post.id,
        owner_id: user.id,
        storage_path: path,
        media_type: mediaType,
        mime_type: file.type,
        byte_size: file.size,
        position
      });
      if (mediaInsert.error) throw mediaInsert.error;
    }
  } catch (uploadError) {
    await supabase.from('posts').delete().eq('id', post.id);
    throw uploadError;
  }
  return post;
}

export async function getSignedMediaUrl(path, expiresIn = 3600) {
  const { data, error } = await supabase.storage.from('facehub-media').createSignedUrl(path, expiresIn);
  if (error) throw error;
  return data.signedUrl;
}

export function watchAuth(callback) {
  return supabase.auth.onAuthStateChange((event, session) => callback(event, session));
}
