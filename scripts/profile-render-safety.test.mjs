import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../www/index.html', import.meta.url), 'utf8');

test('profile follow-count invocation isolates synchronous API throws', async () => {
  const start = html.indexOf('      const followCountsUserId =');
  const end = html.indexOf('\n    }', start);
  assert.ok(start >= 0 && end > start, 'profile follow-count block must exist');
  const block = html.slice(start, end);
  assert.match(block, /Promise\.resolve\(\)\.then\(\(\) => loadFollowCounts\.call\(window\.FaceHUB\.api, followCountsUserId\)\)/);

  const warnings = [];
  const context = {
    window: {
      FaceHUB: { runtime: { session: { user: { id: 'user-a' } } }, api: {
        getUserFollowCounts() { throw new Error('synchronous failure'); }
      } },
      __fhProfileFollowCountsGeneration: 0
    },
    document: { getElementById: () => ({ innerHTML: '' }) },
    console: { warn: (...args) => warnings.push(args) },
    Promise, Number, Math
  };
  vm.createContext(context);
  assert.doesNotThrow(() => vm.runInContext(block, context));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(warnings.length, 1, 'sync failure should be logged as non-fatal');
});

test('profile gallery accepts only HTTP(S) media URLs and defers image decoding', () => {
  const start = html.indexOf("if (profileTab === 'photos') tabBody =");
  const end = html.indexOf("if (profileTab === 'views')", start);
  assert.ok(start >= 0 && end > start, 'profile photo gallery renderer must exist');
  const gallery = html.slice(start, end);
  assert.ok(gallery.includes('if (!/^https?:') && gallery.includes('test(photoUrl)'), 'only HTTP(S) URLs should be rendered');
  assert.match(gallery, /esc\(photoUrl\)/);
  assert.match(gallery, /loading="lazy"/);
  assert.match(gallery, /decoding="async"/);
  assert.match(gallery, /openLightbox\(this\.currentSrc \|\| this\.src\)/);
});

test('profile avatar and cover URLs reject executable and unsupported schemes', () => {
  assert.match(html, /function safeProfileMediaUrl\(value, fallback = ''\)/);
  assert.match(html, /parsed\.protocol === 'http:' \|\| parsed\.protocol === 'https:' \|\| parsed\.protocol === 'blob:'/);
  assert.match(html, /safeProfileMediaUrl\(p\.avatar, DEFAULT_AVATAR\)/);
  assert.ok(html.includes('esc(safeProfileMediaUrl(p.avatar, DEFAULT_AVATAR))'), 'profile avatar markup must use validated URL');
  assert.match(html, /safeProfileMediaUrl\(url, DEFAULT_COVER\)/);
  assert.ok(html.includes('data:image/') && html.includes('png|jpeg|gif|webp'), 'only image data URLs are permitted');
});
