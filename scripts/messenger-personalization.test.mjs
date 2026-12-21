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

const html = readFileSync('www/index.html', 'utf8');

test('optional call-history failures do not block opening message conversations', () => {
  assert.match(html, /Promise\.allSettled\(\[\s*window\.FaceHUB\.api\.loadMessages\(id\),\s*window\.FaceHUB\.api\.loadCallHistory\(id\)\s*\]\)/,
    'message history and optional call history must settle independently');
  assert.match(html, /messagesResult\.status === 'rejected'[\s\S]*?applyMessages\(messagesResult\.value\)[\s\S]*?callsResult\.status === 'fulfilled'/,
    'successful messages must render even when call history is unavailable');
});
