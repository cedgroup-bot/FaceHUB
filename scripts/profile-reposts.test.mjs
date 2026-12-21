import test from 'node:test';
import assert from 'node:assert/strict';
import { selectProfileReposts } from '../www/src/profile-reposts.js';

test('profile Reposts includes only reposts created by the profile owner', () => {
  const posts = [
    { id: 'own-post-repost', authorId: 'user-b', isPostRepost: true, repostOf: { author: 'A' } },
    { id: 'other-user-repost', authorId: 'user-a', isPostRepost: true, repostOf: { author: 'A' } },
    { id: 'own-page-repost', authorId: 'user-b', isPageRepost: true, repostOf: { author: 'Page' } },
    { id: 'ordinary-post', authorId: 'user-b' }
  ];
  assert.deepEqual(selectProfileReposts(posts, 'user-b').map(post => post.id), ['own-post-repost', 'own-page-repost']);
});

test('profile Reposts returns no items without a valid profile owner', () => {
  const posts = [{ id: 'repost', authorId: 'user-a', repostOf: {} }];
  assert.deepEqual(selectProfileReposts(posts, null), []);
  assert.deepEqual(selectProfileReposts(null, 'user-a'), []);
});
