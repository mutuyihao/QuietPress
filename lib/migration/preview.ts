import type { DataClient } from "@/lib/db/data-client";
import type {
  MigrationPreview,
  QuietPressExportV1,
} from "@/lib/migration/types";
import { isSafeRemoteMediaUrl } from "@/lib/migration/utils";

// PostgREST serializes .in() into the URL. Bound both its byte size and the
// number of returned rows, including long percent-encoded Chinese slugs.
async function lookupSlugs(
  db: DataClient,
  table: "posts" | "tags" | "post_slug_redirects",
  slugs: string[],
) {
  const label =
    table === "posts" ? "title" : table === "tags" ? "name" : "post_id";
  const result = new Map<string, string>();
  let group: string[] = [],
    bytes = 0;
  const flush = async () => {
    if (!group.length) return;
    const { data, error } = await db
      .from(table)
      .select(`slug,${label}`)
      .in("slug", group);
    if (error || !data) throw new Error("无法预检迁移包冲突。");
    for (const row of data as unknown as Record<string, string>[])
      result.set(row.slug, row[label]);
    bytes = 0;
    group = [];
  };
  for (const slug of slugs) {
    const cost = encodeURIComponent(slug).length + 4;
    if (group.length >= 100 || bytes + cost > 4500) await flush();
    group.push(slug);
    bytes += cost;
  }
  await flush();
  return result;
}

export async function createMigrationPreview(
  supabase: DataClient,
  migrationPackage: QuietPressExportV1,
): Promise<MigrationPreview> {
  const postSlugs = Array.from(
    new Set(migrationPackage.posts.map((post) => post.slug)),
  );
  const tagSlugs = Array.from(
    new Set(migrationPackage.tags.map((tag) => tag.slug)),
  );

  const [existingPosts, existingTags, redirects] = await Promise.all([
    lookupSlugs(supabase, "posts", postSlugs),
    lookupSlugs(supabase, "tags", tagSlugs),
    lookupSlugs(supabase, "post_slug_redirects", postSlugs),
  ]);

  const postConflicts = migrationPackage.posts
    .filter((post) => existingPosts.has(post.slug) || redirects.has(post.slug))
    .map((post) => ({
      slug: post.slug,
      importedTitle: post.title,
      existingTitle: existingPosts.get(post.slug) || "历史文章链接",
      ...(!existingPosts.has(post.slug) && { redirect: true }),
    }));

  const tagConflicts = migrationPackage.tags
    .filter((tag) => {
      const existing = existingTags.get(tag.slug);
      return existing !== undefined && existing !== tag.name;
    })
    .map((tag) => ({
      slug: tag.slug,
      importedName: tag.name,
      existingName: existingTags.get(tag.slug) || "",
    }));

  const invalidMediaUrls = migrationPackage.media.filter(
    (item) => !isSafeRemoteMediaUrl(item.url),
  ).length;
  const warnings: string[] = [];

  if (migrationPackage.meta.media_library === "unconfigured") {
    warnings.push(
      "来源站没有配置媒体存储。本包包含文章图片链接，未列举媒体库中的其他文件。",
    );
  }

  if (invalidMediaUrls > 0) {
    warnings.push(
      `${invalidMediaUrls} media URL(s) are not safe public HTTP(S) URLs and will not be re-imported.`,
    );
  }

  if (!migrationPackage.settings) {
    warnings.push("This package does not include site settings.");
  }

  if (migrationPackage.media.length === 0) {
    warnings.push("This package does not include media references.");
  }

  return {
    meta: migrationPackage.meta,
    summary: {
      posts: migrationPackage.posts.length,
      tags: migrationPackage.tags.length,
      media: migrationPackage.media.length,
      settings: Boolean(migrationPackage.settings),
      invalidMediaUrls,
    },
    conflicts: {
      posts: postConflicts,
      tags: tagConflicts,
    },
    warnings,
  };
}
