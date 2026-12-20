// Pure helpers for Messenger history ordering and rendering.
export function toChronologicalMessengerMessages(newestFirstRows) {
  if (!Array.isArray(newestFirstRows)) return [];
  return [...newestFirstRows].reverse();
}

export function toMessengerMessageView(message, { profile = null, currentUserId, mediaUrl = null } = {}) {
  return {
    ...message,
    author: profile?.display_name || 'FaceHUB member',
    sharedItem: message.shared_item || null,
    mediaUrl: typeof mediaUrl === 'string' && mediaUrl ? mediaUrl : null,
    from: message.sender_id === currentUserId ? 'me' : 'them'
  };
}
