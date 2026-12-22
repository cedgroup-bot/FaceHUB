import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { selectProfileReposts, sortProfileReposts } from '../www/src/profile-reposts.js';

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

test('mixed post and Page reposts sort newest first by ISO createdAt, not localized display time', () => {
  const reposts = [
    { id: 'older-page', kind: 'page', createdAt: '2026-12-20T08:00:00.000Z', time: '12/20/2026, 4:00:00 PM' },
    { id: 'newest-post', kind: 'post', createdAt: '2026-12-21T02:00:00.000Z', time: '12/21/2026, 10:00:00 AM' },
    { id: 'middle-page', kind: 'page', createdAt: '2026-12-20T12:00:00.000Z', time: '12/20/2026, 8:00:00 PM' }
  ];
  assert.deepEqual(sortProfileReposts(reposts).map(post => post.id), ['newest-post', 'middle-page', 'older-page']);
  assert.deepEqual(reposts.map(post => post.id), ['older-page', 'newest-post', 'middle-page'], 'sorting must not mutate the source array');
});

test('profile Reposts place missing or invalid timestamps last without throwing', () => {
  const reposts = [
    { id: 'invalid', createdAt: 'not-a-date' },
    { id: 'valid', createdAt: '2026-12-21T02:00:00.000Z' },
    { id: 'missing' }
  ];
  assert.deepEqual(sortProfileReposts(reposts).map(post => post.id), ['valid', 'invalid', 'missing']);
  assert.deepEqual(sortProfileReposts(null), []);
});

test('profile Reposts selector is imported and exposed to the profile renderer', () => {
  const source = readFileSync(new URL('../www/src/main.js', import.meta.url), 'utf8');
  assert.match(source, /import\s+\{\s*selectProfileReposts\s*\}\s+from\s+['"]\.\/profile-reposts\.js['"]/);
  assert.match(source, /window\.FaceHUB\.api\s*=\s*\{[\s\\S]*?\\bselectProfileReposts\\b/);
  assert.match(source, /window\.FaceHUB\.api\s*=\s*\{[\s\S]*?\bselectProfileReposts\b/);
