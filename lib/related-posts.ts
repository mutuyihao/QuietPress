import { cache } from "react";
import { unstable_cache } from "next/cache";
import { createPublicDataClient } from "@/lib/db/public";
import {
  mapNestedPostSummary,
  type NestedPostSummaryRow,
} from "@/lib/db/supabase/posts";
import type { PostSummary } from "@/lib/types";

const RELATED_POSTS_REVALIDATE_SECONDS = 3600;

const getRelatedPostsCached = unstable_cache(
  async (
    currentPostId: string,
    tagKey: string,
    limit = 3,
  ): Promise<PostSummary[]> => {
    const tagIds = tagKey ? tagKey.split(",") : [];
    if (tagIds.length === 0) return [];

    const supabase = createPublicDataClient();

    const { data, error } = await supabase.rpc("quietpress_related_posts", {
      current_post_id: currentPostId,
      tag_ids: tagIds,
      limit_count: limit,
    });
    if (error) throw new Error(error.message);
    if (!Array.isArray(data)) throw new Error("Invalid related posts response");
    return (data as NestedPostSummaryRow[]).map(mapNestedPostSummary);
  },
  ["related-posts", "summary-v1", "public-read-v2"],
  {
    tags: ["posts", "tags"],
    revalidate: RELATED_POSTS_REVALIDATE_SECONDS,
  },
);

export const getRelatedPosts = cache(
  (currentPostId: string, tagIds: string[], limit = 3) => {
    const tagKey = [...new Set(tagIds)].sort().join(",");
    return getRelatedPostsCached(currentPostId, tagKey, limit);
  },
);
