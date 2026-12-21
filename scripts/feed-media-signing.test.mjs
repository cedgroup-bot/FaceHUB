import test from 'node:test';
import assert from 'node:assert/strict';
import { createSignedMediaUrlMap, resolveFeedMediaUrl } from '../www/src/feed-media-signing.js';

test('deduplicates paths and requests a one-hour batch once', async () => {
  let calls = 0;
  const result = await createSignedMediaUrlMap(
    ['user/a.jpg', 'user/a.jpg', '', null, 'user/b.mp4'],
    async (paths, expiresIn) => {
      calls++;
      assert.deepEqual(paths, ['user/a.jpg', 'user/b.mp4']);
      assert.equal(expiresIn, 3600);
      return { data: [
        { path: 'user/b.mp4', signedUrl: 'signed-b' },
        { path: 'user/a.jpg', signedUrl: 'signed-a' }
      ], error: null };
    }
  );
  assert.equal(calls, 1);
  assert.deepEqual([...result], [['user/a.jpg', 'signed-a'], ['user/b.mp4', 'signed-b']]);
});

test('maps each item-level signing error to null without losing other URLs', async () => {
  const result = await createSignedMediaUrlMap(
    ['a.jpg', 'b.mp4'],
    async () => ({ data: [
      { path: 'a.jpg', signedUrl: 'signed-a' },
      { path: 'b.mp4', signedUrl: null, error: 'forbidden' }
    ], error: null })
  );
  assert.equal(result.get('a.jpg'), 'signed-a');
  assert.equal(result.get('b.mp4'), null);
});

test('maps a batch-level error to null for every requested path', async () => {
  const warnings = [];
  const result = await createSignedMediaUrlMap(
    ['a.jpg', 'b.mp4'],
    async () => ({ data: null, error: new Error('storage unavailable') }),
    error => warnings.push(error.message)
  );
  assert.deepEqual([...result], [['a.jpg', null], ['b.mp4', null]]);
  assert.deepEqual(warnings, ['storage unavailable']);
});

test('returns an empty map and does not call Storage for empty input', async () => {
  let calls = 0;
  const result = await createSignedMediaUrlMap([], async () => {
    calls++;
    return { data: [], error: null };
  });
  assert.equal(result.size, 0);
  assert.equal(calls, 0);
});

test('ignores malformed response entries and missing signed URLs safely', async () => {
  const result = await createSignedMediaUrlMap(
    ['a.jpg', 'b.jpg'],
    async () => ({ data: [
      null,
      { path: 'a.jpg' },
      { path: 'unrequested.jpg', signedUrl: 'not-used' }
    ], error: null })
  );
  assert.equal(result.get('a.jpg'), null);
  assert.equal(result.get('b.jpg'), null);
  assert.equal(result.has('unrequested.jpg'), false);
});

test('maps a rejected Storage request to null and reports the failure', async () => {
  const warnings = [];
  const result = await createSignedMediaUrlMap(
    ['a.jpg', 'b.mp4'],
    async () => { throw new Error('network disconnected'); },
    error => warnings.push(error.message)
  );
  assert.deepEqual([...result], [['a.jpg', null], ['b.mp4', null]]);
  assert.deepEqual(warnings, ['network disconnected']);
});


test('keeps repost card media recoverable when its signed URL is unavailable', async () => {
  const firstMedia = { media_type: 'video', storage_path: 'account/posts/post/video.mp4' };
  const signedUrls = new Map([[firstMedia.storage_path, null]]);
  const { createRepostMedia } = await import('../www/src/feed-media-signing.js');
  assert.deepEqual(createRepostMedia(firstMedia, signedUrls), {
    type: 'video', url: null, storagePath: 'account/posts/post/video.mp4', thumbnailUrl: null
  });
  assert.equal(createRepostMedia(null, signedUrls), null);
});


test('one repost media signing failure does not block other repost cards', async () => {
  const { createRepostMedia } = await import('../www/src/feed-media-signing.js');
  const failed = { media_type: 'image', storage_path: 'user-a/post-a/photo.jpg' };
  const healthy = { media_type: 'video', storage_path: 'user-b/post-b/clip.mp4' };
  const signedUrls = new Map([[failed.storage_path, null], [healthy.storage_path, 'signed-video']]);
  const cards = [failed, healthy].map(item => createRepostMedia(item, signedUrls));
  assert.deepEqual(cards, [
    { type: 'image', url: null, storagePath: failed.storage_path },
    { type: 'video', url: 'signed-video', storagePath: healthy.storage_path, thumbnailUrl: null }
  ]);
});


test('Feed media URL signing failure returns null and reports the error', async () => {
  const warnings = [];
  const url = await resolveFeedMediaUrl(
    'page-owner/posts/post-1/photo.jpg',
    async () => { throw new Error('temporary Storage failure'); },
    error => warnings.push(error.message)
  );
  assert.equal(url, null);
  assert.deepEqual(warnings, ['temporary Storage failure']);
});

test('Feed media URL signing success returns the signed URL', async () => {
  const url = await resolveFeedMediaUrl(
    'page-owner/posts/post-1/photo.jpg',
    async path => `signed:${path}`
  );
  assert.equal(url, 'signed:page-owner/posts/post-1/photo.jpg');
});

test('attaches a separately signed private poster URL to video repost media', async () => {
  const { createRepostMedia } = await import('../www/src/feed-media-signing.js');
  const media = { media_type: 'video', storage_path: 'owner/posts/post/clip.mp4' };
  const urls = new Map([
    [media.storage_path, 'signed-video'],
    [media.storage_path + '.thumbnail.jpg', 'signed-poster']
  ]);
  assert.deepEqual(createRepostMedia(media, urls), {
    type: 'video', url: 'signed-video', storagePath: media.storage_path,
    thumbnailUrl: 'signed-poster'
  });
});
