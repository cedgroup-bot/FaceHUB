import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync('www/messenger-personalization.js', 'utf8');

test('quick emoji updates are idempotent under the thread MutationObserver', () => {
  assert.match(source, /if\(b\.textContent!==emoji\)b\.textContent=emoji;/,
    'quickButton must not replace its text node when the emoji is unchanged');
  assert.match(source, /new MutationObserver\(\(\)=>\{if\(activeId\)ensureButton\(\);\}\)\.observe\(root,\{childList:true,subtree:true\}\)/,
    'the regression test must remain tied to the Messenger observer integration');
});
