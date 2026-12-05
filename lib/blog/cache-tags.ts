import { createHash } from "node:crypto";
import { encodeRouteSegment } from "@/lib/route-segments";

export const POST_VISIBILITY_CACHE_TAG = "post-visibility";

const MAX_CACHE_TAG_LENGTH = 256;
const POST_CACHE_TAG_PREFIX = "post:";
const MAX_POST_CACHE_TAG_SLUG_LENGTH =
  MAX_CACHE_TAG_LENGTH - POST_CACHE_TAG_PREFIX.length;
const SAFE_CACHE_TAG_SLUG_PATTERN = /^[A-Za-z0-9_-]+$/;

function hashSlug(slug: string): string {
  return createHash("sha256").update(slug).digest("hex");
}

export function getPostCacheTag(slug: string): string {
  // Route params can arrive decoded or percent-encoded. Invalidation receives
  // the stored slug, so equivalent public URLs must always share their tag.
  const normalizedSlug = encodeRouteSegment(slug);

  if (
    normalizedSlug.length <= MAX_POST_CACHE_TAG_SLUG_LENGTH &&
    SAFE_CACHE_TAG_SLUG_PATTERN.test(normalizedSlug)
  ) {
    return `${POST_CACHE_TAG_PREFIX}${normalizedSlug}`;
  }

  return `${POST_CACHE_TAG_PREFIX}${hashSlug(normalizedSlug)}`;
}
