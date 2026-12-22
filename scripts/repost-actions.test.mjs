import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const html = readFileSync(new URL('../www/index.html', import.meta.url), 'utf8');

test('Feed repost cards expose a repost action to other accounts', () => {
  assert.match(html, /!p\.isOwn\s*\?\s*`<button onclick="openRepostModal\('feed','\$\{p\.id\}'\)"/);
});

test('Page repost cards can be reposted to a personal Feed or an owned Page', () => {
  assert.match(html, /const canChoosePage = source === 'page' \|\| !!item\.isPagePost \|\| !!item\.isPageRepost;/);
  assert.match(html, /source === 'feed' && \(item\.isPagePost \|\| item\.isPageRepost\)/);
  assert.match(html, /const sourcePostId = item\.isPageRepost \? item\.sourcePostId : id;/);
  assert.match(html, /createPagePostRepost\(sourcePostId, quote, targetPageId\)/);
});

test('reposting a repost resolves to its original source instead of nesting repost rows', () => {
  assert.match(html, /item\.isPostRepost \? item\.sourcePostId : id/);
  assert.match(html, /const sourcePostId = item\.isPageRepost \? item\.sourcePostId : id;/);
});
