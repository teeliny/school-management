// Cache tags for the public blog. Phase 9 step 6's revalidation route clears
// these when a post is published, edited after publishing, or archived.
export const BLOG_MEDIA_CACHE_TAG = "blog-media";
export const blogMediaCacheTag = (mediaId: string) => `blog-media:${mediaId}`;
