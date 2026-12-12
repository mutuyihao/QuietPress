import { jsonTextValues, type SqlDialect } from "./dialect";
import { randomUUID } from "node:crypto";
import {
  migrationImportOptionsSchema,
  quietPressExportV1Schema,
} from "@/lib/migration/types";
import type { D1Executor } from "./transport";

const importFields = [
  "title",
  "excerpt",
  "content_markdown",
  "cover_image_url",
  "status",
  "seo_title",
  "seo_description",
  "canonical_url",
  "noindex",
  "reading_time_minutes",
  "views_count",
  "published_at",
] as const;

/** Plan all writes in one D1 batch so conflict choices see preceding rows and roll back together. */
export function planD1Import(
  args: Record<string, unknown>,
  editorId: string,
  dialect: SqlDialect = "sqlite",
  receipt?: { operationId: string },
) {
  const payload = quietPressExportV1Schema.parse(args.payload);
  const choices = (args.choices ?? {}) as Record<string, unknown>;
  const options = migrationImportOptionsSchema.parse({
    importSettings: args.import_settings,
    postActions: choices.postConflicts,
    tagActions: choices.tagConflicts,
  });
  const now = new Date().toISOString();
  const result = {
    settings_imported: Boolean(options.importSettings && payload.settings),
    tags_created: 0,
    tags_reused: 0,
    tags_updated: 0,
    posts_created: 0,
    posts_overwritten: 0,
    posts_skipped: 0,
    posts_duplicated: 0,
  };
  const statements: { sql: string; params: unknown[] }[] = [];
  const counters: ((outcomes: Record<string, unknown>[][]) => void)[] = [];
  const add = (sql: string, params: unknown[]) =>
    statements.push({ sql, params }) - 1;
  const countInReceipt = (assignments: string, params: unknown[] = []) => {
    if (receipt)
      add(
        `UPDATE import_operations SET ${assignments} WHERE editor_id=? AND operation_id=?`,
        [...params, editorId, receipt.operationId],
      );
  };
  if (dialect === "postgres") add("SELECT pg_advisory_xact_lock(17680201)", []);
  if (options.importSettings && payload.settings) {
    countInReceipt("settings_imported=1");
    // The destination owns its public URL, just as for a full restore.
    const entries = Object.entries(payload.settings)
      .filter(([key]) => key !== "base_url")
      .map(
        ([k, v]) =>
          [
            k,
            typeof v === "boolean"
              ? Number(v)
              : k === "social_links"
                ? JSON.stringify(v)
                : v,
          ] as const,
      );
    const keys = entries.map(([k]) => k);
    add(
      `INSERT INTO site_settings (id, ${keys.join(", ")}, updated_at) VALUES ('main', ${keys.map(() => "?").join(", ")}, ?) ON CONFLICT(id) DO UPDATE SET ${[...keys, "updated_at"].map((k) => `${k} = excluded.${k}`).join(", ")}`,
      [...entries.map(([, v]) => v), now],
    );
  }
  for (const tag of payload.tags) {
    countInReceipt(
      `tags_created=tags_created+CASE WHEN NOT EXISTS(SELECT 1 FROM tags WHERE slug=?) THEN 1 ELSE 0 END,
      tags_updated=tags_updated+CASE WHEN ?=1 AND EXISTS(SELECT 1 FROM tags WHERE slug=? AND name<>?) THEN 1 ELSE 0 END,
      tags_reused=tags_reused+CASE WHEN EXISTS(SELECT 1 FROM tags WHERE slug=? AND (?=0 OR name=?)) THEN 1 ELSE 0 END`,
      [
        tag.slug,
        Number(options.tagActions[tag.slug] === "overwrite"),
        tag.slug,
        tag.name,
        tag.slug,
        Number(options.tagActions[tag.slug] === "overwrite"),
        tag.name,
      ],
    );
    const updated =
      options.tagActions[tag.slug] === "overwrite"
        ? add(
            "UPDATE tags SET name = ? WHERE slug = ? AND name <> ? RETURNING id",
            [tag.name, tag.slug, tag.name],
          )
        : -1;
    const created = add(
      "INSERT INTO tags (id, name, slug, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(slug) DO NOTHING RETURNING id",
      [randomUUID(), tag.name, tag.slug, tag.created_at ?? now],
    );
    counters.push((outcomes) => {
      if (outcomes[created].length) result.tags_created++;
      else if (outcomes[updated]?.length) result.tags_updated++;
      else result.tags_reused++;
    });
  }
  // A generated copy always has a longer slug than its source. Claim
  // package-owned slugs first so a copy cannot displace a later article.
  const posts = [...payload.posts].sort(
    (a, b) => b.slug.length - a.slug.length,
  );
  for (const post of posts) {
    const action = options.postActions[post.slug] ?? "skip";
    const occupied =
      "(EXISTS(SELECT 1 FROM posts WHERE slug=?) OR EXISTS(SELECT 1 FROM post_slug_redirects WHERE slug=?))";
    countInReceipt(
      `posts_created=posts_created+CASE WHEN NOT ${occupied} THEN 1 ELSE 0 END,
      posts_overwritten=posts_overwritten+CASE WHEN ?='overwrite' AND EXISTS(SELECT 1 FROM posts WHERE slug=?) THEN 1 ELSE 0 END,
      posts_duplicated=posts_duplicated+CASE WHEN ?='duplicate' AND ${occupied} THEN 1 ELSE 0 END,
      posts_skipped=posts_skipped+CASE WHEN ?<>'duplicate' AND ${occupied} AND NOT (?='overwrite' AND EXISTS(SELECT 1 FROM posts WHERE slug=?)) THEN 1 ELSE 0 END`,
      [
        post.slug,
        post.slug,
        action,
        post.slug,
        action,
        post.slug,
        post.slug,
        action,
        post.slug,
        post.slug,
        action,
        post.slug,
      ],
    );
    const id = randomUUID();
    const values = importFields.map((key) =>
      key === "noindex" ? Number(post.noindex) : post[key],
    );
    const updated =
      action === "overwrite"
        ? add(
            `UPDATE posts SET ${importFields.map((k) => `${k} = ?`).join(", ")}, author_id = ?, updated_at = ? WHERE slug = ? RETURNING id`,
            [...values, editorId, now, post.slug],
          )
        : -1;
    // Generate -imported, -imported-2 ... in the transaction, including reserved old slugs.
    const created = add(
      `WITH RECURSIVE input(base, action) AS (VALUES (?, ?)), candidates(slug, n) AS (
      SELECT base, 0 FROM input UNION ALL
      SELECT base || CASE WHEN n = 0 THEN '-imported' ELSE '-imported-' || (n + 1) END, n + 1
      FROM candidates c, input WHERE action = 'duplicate' AND (EXISTS (SELECT 1 FROM posts p WHERE p.slug = c.slug) OR EXISTS (SELECT 1 FROM post_slug_redirects r WHERE r.slug = c.slug))
    ) INSERT INTO posts (id, slug, ${importFields.join(", ")}, author_id, created_at, updated_at)
      SELECT ?, c.slug, ${values.map(() => "?").join(", ")}, ?, ?, ? FROM candidates c
      WHERE NOT EXISTS (SELECT 1 FROM posts p WHERE p.slug = c.slug) AND NOT EXISTS (SELECT 1 FROM post_slug_redirects r WHERE r.slug = c.slug) LIMIT 1 RETURNING slug`,
      [
        post.slug,
        action,
        id,
        ...values,
        editorId,
        post.created_at ?? now,
        post.updated_at ?? now,
      ],
    );
    const target =
      action === "overwrite" ? "(SELECT id FROM posts WHERE slug = ?)" : "?";
    const targetKey = action === "overwrite" ? post.slug : id;
    if (action === "overwrite")
      add(`DELETE FROM post_tags WHERE post_id = ${target}`, [targetKey]);
    if (post.tag_slugs.length) {
      add(
        `INSERT INTO post_tags (post_id, tag_id) SELECT p.id, t.id FROM posts p, tags t WHERE p.id = ${target} AND t.slug IN (SELECT value FROM ${jsonTextValues(dialect)}) ON CONFLICT DO NOTHING`,
        [targetKey, JSON.stringify(post.tag_slugs)],
      );
    }
    counters.push((outcomes) => {
      if (outcomes[updated]?.length) result.posts_overwritten++;
      else if (!outcomes[created].length) result.posts_skipped++;
      else if (outcomes[created][0].slug === post.slug) result.posts_created++;
      else result.posts_duplicated++;
    });
  }
  return {
    statements,
    result: (outcomes: Record<string, unknown>[][]) => {
      for (const count of counters) count(outcomes);
      return result;
    },
  };
}

export async function importD1Package(
  db: D1Executor,
  args: Record<string, unknown>,
  editorId: string,
  dialect: SqlDialect = "sqlite",
) {
  const plan = planD1Import(args, editorId, dialect);
  return plan.result(
    plan.statements.length ? await db.batch(plan.statements) : [],
  );
}
