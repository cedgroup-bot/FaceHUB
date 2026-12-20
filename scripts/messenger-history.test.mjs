import test from 'node:test';
import assert from 'node:assert/strict';
import { toChronologicalMessengerMessages, toMessengerMessageView } from '../www/src/messenger-history.js';

test('Messenger history returns the newest selected page in chronological order', () => {
  const newestFirst = [
    { id: 'm103', created_at: '2026-12-20T10:03:00Z' },
    { id: 'm102', created_at: '2026-12-20T10:02:00Z' },
    { id: 'm101', created_at: '2026-12-20T10:01:00Z' }
  ];
  assert.deepEqual(toChronologicalMessengerMessages(newestFirst).map(row => row.id), ['m101', 'm102', 'm103']);
  assert.deepEqual(newestFirst.map(row => row.id), ['m103', 'm102', 'm101'], 'input is not mutated');
});

test('a failed attachment URL does not remove the message or its durable media path', () => {
  const message = {
    id: 'm1', sender_id: 'user-a', body: 'Here is the photo',
    media_path: 'user-a/messages/conversation/photo.jpg', media_type: 'image',
    shared_item: null
  };
  const view = toMessengerMessageView(message, { currentUserId: 'user-a', mediaUrl: null });
  assert.equal(view.body, 'Here is the photo');
  assert.equal(view.media_path, message.media_path);
  assert.equal(view.mediaUrl, null);
  assert.equal(view.from, 'me');
});

test('sender profile failure falls back without hiding the message', () => {
  const view = toMessengerMessageView(
    { id: 'm2', sender_id: 'user-b', body: 'Hello', shared_item: { type: 'note' } },
    { currentUserId: 'user-a', profile: null, mediaUrl: null }
  );
  assert.equal(view.author, 'FaceHUB member');
  assert.equal(view.from, 'them');
  assert.deepEqual(view.sharedItem, { type: 'note' });
});
