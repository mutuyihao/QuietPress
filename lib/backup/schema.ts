import { z } from "zod";
import {
  quietPressExportPostSchema,
  quietPressExportSettingsSchema,
} from "@/lib/migration/types";

export const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
export const MAX_BACKUP_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_BACKUP_ROWS = 50_000;
export function backupFileName(omitViewEvents: boolean) {
  return omitViewEvents
    ? "quietpress-backup-v2-no-view-events.json"
    : "quietpress-backup-v2.json";
}
const id = z.string().uuid();
const text = z.string().nullable();
const boolean = z
  .union([z.boolean(), z.literal(0), z.literal(1)])
  .transform(Boolean);
const date = z
  .string()
  .refine((s) => Number.isFinite(Date.parse(s)), "无效日期")
  .transform((s) => new Date(s).toISOString());
const rows = <T extends z.ZodTypeAny>(schema: T) =>
  z.array(schema).max(MAX_BACKUP_ROWS);

export const backupDataSchema = z
  .object({
    settings: quietPressExportSettingsSchema.extend({
      comments_enabled: boolean,
      image_compression_enabled: boolean,
      social_links: z.preprocess((value) => {
        try {
          return typeof value === "string" ? JSON.parse(value) : value;
        } catch {
          return value;
        }
      }, z.record(z.string())),
    }),
    posts: rows(
      quietPressExportPostSchema.omit({ tag_slugs: true }).extend({
        id,
        noindex: boolean,
        created_at: date,
        updated_at: date,
        published_at: date.nullable(),
      }),
    ),
    tags: rows(
      z.object({
        id,
        name: z.string().min(1),
        slug: z.string().min(1),
        created_at: date,
      }),
    ),
    post_tags: rows(z.object({ post_id: id, tag_id: id })),
    comments: rows(
      z.object({
        id,
        post_id: id,
        parent_id: id.nullable(),
        author_name: z.string(),
        author_email: text,
        author_website: text,
        content: z.string(),
        status: z.enum(["pending", "approved", "spam"]),
        ip_hash: text,
        created_at: date,
      }),
    ),
    post_revisions: rows(
      z.object({
        id,
        post_id: id,
        title: z.string(),
        content_markdown: z.string(),
        excerpt: text,
        created_at: date,
      }),
    ),
    post_slug_redirects: rows(
      z.object({ id, post_id: id, slug: z.string().min(1), created_at: date }),
    ),
    newsletter_subscribers: rows(
      z.object({
        id,
        email: z.string(),
        status: z.enum(["active", "unsubscribed"]),
        created_at: date,
        updated_at: date,
      }),
    ),
    view_events: rows(z.object({ post_id: id, viewed_at: date })),
    // Inside the hashed payload. Absence preserves the original v2 checksum.
    view_events_omitted: z.literal(true).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.view_events_omitted && data.view_events.length)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["view_events"],
        message: "已标记省略逐次阅读记录的备份不能包含阅读明细。",
      });
    const fail = () =>
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "备份存在重复记录或无效关联。",
      });
    const posts = new Set(data.posts.map((row) => row.id));
    const tags = new Set(data.tags.map((row) => row.id));
    for (const table of [
      data.posts,
      data.tags,
      data.comments,
      data.post_revisions,
      data.post_slug_redirects,
      data.newsletter_subscribers,
    ]) {
      if (new Set(table.map((row) => row.id)).size !== table.length) fail();
    }
    if (
      new Set(data.posts.map((row) => row.slug)).size !== data.posts.length ||
      new Set(data.tags.map((row) => row.slug)).size !== data.tags.length
    )
      fail();
    for (const row of [
      ...data.post_tags,
      ...data.comments,
      ...data.post_revisions,
      ...data.post_slug_redirects,
      ...data.view_events,
    ])
      if (!posts.has(row.post_id)) fail();
    for (const row of data.post_tags) if (!tags.has(row.tag_id)) fail();
    const comments = new Map(data.comments.map((row) => [row.id, row]));
    const visited = new Set<string>();
    for (const comment of data.comments) {
      const chain = new Set<string>();
      let current: typeof comment | undefined = comment;
      while (current && !visited.has(current.id)) {
        if (chain.has(current.id)) {
          fail();
          break;
        }
        chain.add(current.id);
        if (!current.parent_id) break;
        const parent = comments.get(current.parent_id);
        if (!parent || parent.post_id !== current.post_id) {
          fail();
          break;
        }
        current = parent;
      }
      for (const item of chain) visited.add(item);
    }
  });

export type BackupData = z.infer<typeof backupDataSchema>;
export const backupFileSchema = z.object({
  url: z.string().min(1),
  // One local object can be referenced by several relative/absolute URLs.
  // Older v2 files store one record per URL and have no aliases.
  aliases: z.array(z.string().min(1)).max(MAX_BACKUP_ROWS).optional(),
  name: z.string(),
  content_type: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  data: z.string().max(Math.ceil(MAX_BACKUP_FILE_BYTES / 3) * 4),
});
export const backupSchema = z.object({
  format: z.literal("quietpress-backup"),
  version: z.literal(2),
  created_at: date,
  data: backupDataSchema,
  data_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  files: z.array(backupFileSchema).max(MAX_BACKUP_ROWS),
});
export type QuietPressBackup = z.infer<typeof backupSchema>;

export const BACKUP_TABLES = [
  "posts",
  "tags",
  "post_tags",
  "comments",
  "post_revisions",
  "post_slug_redirects",
  "newsletter_subscribers",
  "view_events",
] as const;

/** Both SQL adapters and Supabase return at most limit + 1 rows per table. */
export function oversizedBackupTable(snapshot: unknown) {
  if (!snapshot || typeof snapshot !== "object") return;
  return BACKUP_TABLES.find((table) => {
    const rows = (snapshot as Record<string, unknown>)[table];
    return Array.isArray(rows) && rows.length > MAX_BACKUP_ROWS;
  });
}
