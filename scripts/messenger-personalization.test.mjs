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


test('sending snapshots the conversation and draft to prevent cross-chat corruption', () => {
  const start = html.indexOf('async function sendChatMessage()');
  const end = html.indexOf('async function deleteChatMessage', start);
  assert.ok(start >= 0 && end > start, 'sendChatMessage must exist');
  const send = html.slice(start, end);
  assert.match(send, /if \(sendingChatMessage\) return;/, 'duplicate taps must be blocked');
  assert.match(send, /const conversationId = activeChatId;/, 'destination must be captured before awaiting');
  assert.match(send, /sendMessage\(conversationId, text, file\)/, 'send must use the captured destination and file');
  assert.match(send, /activeChatId === conversationId && inp\.value\.trim\(\) === text && pendingChatFile === file/,
    'draft clearing must be guarded against chat switches and edits');
  assert.doesNotMatch(send, /openChatThread\(activeChatId\)/, 'send completion must not reopen an unrelated active chat');
});


const backend = readFileSync('www/src/backend.js', 'utf8');

test('conversation membership survives missing optional profile metadata', () => {
  assert.match(backend, /members: \(memberships \|\| \[\]\)\.filter\(row => row\.conversation_id === conversation\.id\)\s*\.map\(row => byId\.get\(row\.user_id\) \|\| \{\s*id: row\.user_id, display_name: 'FaceHUB member', avatar_url: null\s*\}\)/,
    'all RLS-visible member IDs must remain in the conversation model');
});


const calls = readFileSync('www/src/calls.js', 'utf8');

test('stale WebRTC callbacks cannot publish signals into a later call', () => {
  assert.match(calls, /async function publish\(type, payload = \{\}, expectedCallId = active\?\.id\)/,
    'signal publishing must accept the call ID captured by the callback');
  assert.match(calls, /active\.id !== expectedCallId/,
    'signal publishing must reject callbacks from an ended or replaced call');
  assert.match(calls, /active\?\.id === callId && active\.pc === pc/,
    'ICE callbacks must be tied to their original call and peer connection');
  assert.match(calls, /if \(active\?\.id !== callId \|\| active\.pc !== pc\) return;/,
    'late peer-connection state events must not mutate a different call');
});

test('late getUserMedia results cannot overwrite a newer call stream', () => {
  assert.match(calls, /let stream;[\\s\\S]*?stream = await navigator\\.mediaDevices\\.getUserMedia/);
  assert.match(calls, /if \(active\?\.id !== callId \|\| active\.pc !== pc\) \{[\\s\\S]*?stream\.getTracks\(\)\.forEach\(track => track\.stop\(\)\)/);
  assert.match(calls, /localStream = stream;/);
  assert.doesNotMatch(calls, /localStream = await navigator\.mediaDevices\.getUserMedia/);
});

test('local chat notices do not rebuild unchanged DOM on every render', () => {
  assert.match(source, /if\(current===key\)return;/);
  assert.match(source, /data-fh-notice-id/);
});
