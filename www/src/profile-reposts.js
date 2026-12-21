// Keep the public Feed global while restricting a profile's Reposts tab to its owner.
export function selectProfileReposts(posts, profileOwnerId) {
  if (!profileOwnerId || !Array.isArray(posts)) return [];
  return posts.filter(post => Boolean(post?.repostOf) && post.authorId === profileOwnerId);
}

// Sort mixed post/Page repost records by their persisted ISO timestamps.
// Invalid timestamps are kept last rather than destabilizing the comparator.
export function sortProfileReposts(reposts) {
  if (!Array.isArray(reposts)) return [];
  return [...reposts].sort((a, b) => {
    const aTime = Date.parse(a?.createdAt);
    const bTime = Date.parse(b?.createdAt);
    const aValid = Number.isFinite(aTime);
    const bValid = Number.isFinite(bTime);
    if (aValid && bValid) return bTime - aTime;
    if (aValid) return -1;
    if (bValid) return 1;
    return 0;
  });
}
