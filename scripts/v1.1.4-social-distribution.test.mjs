import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const backend = readFileSync('www/src/backend.js', 'utf8');
const main = readFileSync('www/src/main.js', 'utf8');
const html = readFileSync('www/index.html', 'utf8');

test('followed Page posts are queried through the authenticated Feed path', () => {
  assert.match(backend, /from\('page_followers'\)[\s\S]*?eq\('user_id', currentUserId\)/);
  assert.match(backend, /from\('page_posts'\)[\s\S]*?\.in\('page_id', pageIds\)/);
  assert.match(backend, /pagePosts = \(pageRows \|\| \[\]\)\.map\(row => \(\{[\s\S]*?isPagePost: true/);
  assert.match(backend, /return \[\.\.\.regularPosts, \.\.\.pagePosts/);
});

test('Feed realtime invalidates on Page posts, follows, and Page reposts', () => {
  const watcher = backend.slice(backend.indexOf('export function watchFeedPosts'), backend.indexOf('export async function loadFeed'));
  for (const table of ['page_posts', 'page_followers', 'page_post_reposts']) {
    assert.match(watcher, new RegExp("table: '" + table + "'"));
  }
});

test('Video Feed includes video media from followed Pages as well as member posts', () => {
  assert.match(html, /state\.videos = state\.posts\.filter\(post => post\.media\?\.type === 'video'\)/);
  assert.doesNotMatch(html, /state\.posts\.filter\(post => !post\.isPagePost && post\.media\?\.type === 'video'\)/);
  assert.match(html, /isPagePost: !!post\.isPagePost/);
});

test('Messenger supports cursor-based older history without changing the default latest-page call', () => {
  assert.match(backend, /export async function loadMessages\(conversationId, limit = 100, before = null\)/);
  assert.match(backend, /export async function loadMessages\(conversationId, limit = 100, before = null\)/);
  assert.match(backend, /historyQuery\.or\([\s\S]*?created_at\.lt\.[\s\S]*?created_at\.eq\.[\s\S]*?id\.lt\./);
  assert.match(backend, /validCursorId/);
  assert.match(main, /\bloadMessages\b/);
  assert.match(html, /loadOlderChatMessages\(\)/);
  assert.match(html, /loadMessages\(activeChatId, 100, cursor\)/);
  assert.match(html, /\{ created_at: firstMessage\.created_at, id: firstMessage\.id \}/);
});

test('People You May Know prioritizes mutual connections and excludes friends and pending requests', () => {
  assert.match(backend, /!friendIds\.has\(p\.id\) && !pendingIds\.has\(p\.id\)/);
  assert.match(backend, /\.sort\(\(a, b\) => \(b\.mutualCount - a\.mutualCount\)/);
});
