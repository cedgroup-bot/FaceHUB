import { registerPlugin } from '@capacitor/core';

const ChatBubbles = registerPlugin('ChatBubbles');

export async function showMessengerBubble({ conversationId, title, body }) {
  if (!conversationId) throw new Error('conversationId is required');
  return ChatBubbles.showBubble({
    conversationId: String(conversationId),
    title: String(title || 'FaceHUB'),
    body: String(body || 'New message')
  });
}

export async function hideMessengerBubble(conversationId) {
  if (!conversationId) return;
  return ChatBubbles.hideBubble({ conversationId: String(conversationId) });
}
