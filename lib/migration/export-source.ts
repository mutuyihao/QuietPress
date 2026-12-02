import type { DataClient } from "@/lib/db/data-client";
import type { Post, SiteSettings, Tag } from "@/lib/types";

const pageSize = 200;
type Association = { post_id: string; tag_id: string };
type ExportRows = { posts: Post; tags: Tag; post_tags: Association };

async function readAll<T extends keyof ExportRows>(
  db: DataClient,
  table: T,
): Promise<ExportRows[T][]> {
  const rows: ExportRows[T][] = [];
  const seen = new Set<string>();
  let total: number | undefined;
  do {
    const query = db.from(table).select("*", { count: "exact" });
    if (table === "post_tags") query.order("post_id").order("tag_id");
    else query.order("id");
    const { data, count, error } = await query.range(
      rows.length,
      rows.length + pageSize - 1,
    );
    if (error || !data || count === null || count === undefined)
      throw new Error(`无法读取 ${table} 的完整内容。`);
    total ??= count;
    if (total !== count || (!data.length && rows.length < total))
      throw new Error(
        `导出期间 ${table} 的数量发生变化或读取提前结束，请重试。`,
      );
    for (const row of data) {
      const key =
        table === "post_tags"
          ? JSON.stringify([row.post_id, row.tag_id])
          : row.id;
      if (seen.has(key))
        throw new Error(`导出期间 ${table} 的分页出现重复，请重试。`);
      seen.add(key);
    }
    rows.push(...(data as ExportRows[T][]));
  } while (rows.length < total);
  if (rows.length !== total) throw new Error(`无法核对 ${table} 的导出数量。`);
  return rows;
}

export async function readExportSource(db: DataClient) {
  const [posts, tags, links, settingsResult] = await Promise.all([
    readAll(db, "posts"),
    readAll(db, "tags"),
    readAll(db, "post_tags"),
    db.from("site_settings").select("*").eq("id", "main").single(),
  ]);
  if (settingsResult.error || !settingsResult.data)
    throw new Error("无法读取站点设置，导出已中止。");
  const tagById = new Map(tags.map((tag) => [tag.id, tag.slug]));
  const tagSlugs = new Map(posts.map((post) => [post.id, [] as string[]]));
  for (const link of links) {
    const tag = tagById.get(link.tag_id);
    const postTags = tagSlugs.get(link.post_id);
    if (!tag || !postTags)
      throw new Error("导出期间文章与标签关联发生变化，请重试。");
    postTags.push(tag);
  }
  return {
    posts,
    tags,
    tagSlugs,
    settings: settingsResult.data as SiteSettings,
  };
}
