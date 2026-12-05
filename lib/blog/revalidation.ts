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
  revalidateTag("posts", "max");
  revalidateTag("tags", "max");
  revalidateTag("settings", "max");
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
  revalidateTag("tags", "max");
  revalidateTag("posts", "max");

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
  revalidateTag("settings", "max");
}
