// Pure batching adapter for Feed media URL signing. Kept separate so its
// deduplication and partial-failure behavior can be tested without Supabase.
export async function createSignedMediaUrlMap(paths, createSignedUrls, onError = () => {}) {
  const uniquePaths = [...new Set(
    (paths || []).filter(path => typeof path === 'string' && path.length > 0)
  )];
  if (!uniquePaths.length) return new Map();

  let response;
  try {
    response = await createSignedUrls(uniquePaths, 3600);
  } catch (error) {
    onError(error);
    return new Map(uniquePaths.map(path => [path, null]));
  }

  const { data, error } = response || {};
  if (error) {
    onError(error);
    return new Map(uniquePaths.map(path => [path, null]));
  }

  const urls = new Map();
  for (const item of data || []) {
    if (item?.path) urls.set(item.path, item.error ? null : (item.signedUrl || null));
  }
  return new Map(uniquePaths.map(path => [path, urls.get(path) || null]));
}


// Preserve repost media metadata when signing is temporarily unavailable.
// The UI can use storagePath to retry without failing the complete Feed load.
export function createRepostMedia(firstMedia, signedUrls) {
  if (!firstMedia) return null;
  return {
    type: firstMedia.media_type,
    url: signedUrls?.get(firstMedia.storage_path) || null,
    storagePath: firstMedia.storage_path
  };
}


// A single Feed card must survive a temporary signed-URL failure.
export async function resolveFeedMediaUrl(path, signUrl, onError = () => {}) {
  if (!path) return null;
  try {
    return await signUrl(path);
  } catch (error) {
    onError(error);
    return null;
  }
}
