import { revalidatePath, revalidateTag } from "next/cache";
import {
  getPostCacheTag,
  POST_VISIBILITY_CACHE_TAG,
} from "@/lib/blog/cache-tags";
import { postPath, tagPath } from "@/lib/route-segments";

export function revalidateAllContent() {
  revalidatePath("/", "layout");
  revalidatePath("/");
  revalidatePath("/admin");
  revalidatePath("/admin/posts/[id]", "page");
  revalidatePath("/admin/tags");
  revalidatePath("/admin/comments");
  revalidatePath("/admin/migration");
  revalidatePath("/admin/settings");
  revalidatePath("/admin/settings/migration");
  revalidatePath("/about");
  revalidatePath("/page/[pageNumber]", "page");
  revalidatePath("/tags");
  revalidatePath("/posts/[slug]", "page");
  revalidatePath("/rss.xml");
  revalidatePath("/sitemap.xml");
  revalidatePath("/robots.txt");
  revalidateTag("posts", { expire: 0 });
  revalidateTag("tags", { expire: 0 });
  revalidateTag("settings", { expire: 0 });
  revalidateTag(POST_VISIBILITY_CACHE_TAG, { expire: 0 });
}

export function revalidatePostContent(
  ...slugs: Array<string | null | undefined>
) {
  invalidatePosts(slugs, "max");
}

export function revalidatePostVisibility(slugs: string[]) {
  if (!slugs.length) return;
  const profile = { expire: 0 };
  invalidatePosts(slugs, profile);
  // Old slugs and encoded URL variants can resolve to the same post. Expire
  // cached lookups of those aliases as soon as its public visibility changes.
  revalidateTag(POST_VISIBILITY_CACHE_TAG, profile);
}

function invalidatePosts(
  slugs: Array<string | null | undefined>,
  profile: "max" | { expire: number },
) {
  revalidatePath("/");
  revalidatePath("/admin");
  revalidatePath("/page/[pageNumber]", "page");
  revalidatePath("/rss.xml");
  revalidatePath("/sitemap.xml");
  revalidateTag("posts", profile);
  // An edited article may opt out of indexing while remaining published.
  revalidateTag("sitemap-posts", { expire: 0 });

  const uniqueSlugs = Array.from(
    new Set(slugs.filter((slug): slug is string => Boolean(slug))),
  );

  for (const slug of uniqueSlugs) {
    revalidatePath(postPath(slug));
    // A content write must not serve one stale article (or old-slug body) while
    // refreshing in the background. Lists can retain their separate policy.
    revalidateTag(getPostCacheTag(slug), { expire: 0 });
  }
}

export function revalidateTagContent(
  ...slugs: Array<string | null | undefined>
) {
  revalidatePath("/admin/tags");
  revalidatePath("/tags");
  // Detail pages embed tag names and hrefs. A taxonomy edit must
  // refresh both old and new addresses on the very next read.
  const renamedOrDeleted = slugs.some(Boolean);
  const profile = renamedOrDeleted ? { expire: 0 } : "max";
  revalidateTag("tags", profile);
  revalidateTag("posts", profile);
  if (renamedOrDeleted) {
    revalidateTag("tag-metadata", { expire: 0 });
    revalidatePath("/tags/[slug]", "page");
  }

  for (const slug of slugs) {
    if (slug) revalidatePath(tagPath(slug));
  }
}

export function revalidateCommentContent(slug?: string | null) {
  revalidatePath("/admin/comments");
  if (slug) revalidatePath(postPath(slug));
}

export function revalidateSettingsContent() {
  revalidatePath("/", "layout");
  revalidatePath("/");
  revalidatePath("/about");
  revalidatePath("/page/[pageNumber]", "page");
  revalidatePath("/rss.xml");
  revalidatePath("/sitemap.xml");
  revalidatePath("/robots.txt");
  revalidatePath("/admin/settings");
  revalidateTag("settings", { expire: 0 });
}
