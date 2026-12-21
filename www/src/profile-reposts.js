// Keep the public Feed global while restricting a profile's Reposts tab to its owner.
export function selectProfileReposts(posts, profileOwnerId) {
  if (!profileOwnerId || !Array.isArray(posts)) return [];
  return posts.filter(post => Boolean(post?.repostOf) && post.authorId === profileOwnerId);
}
