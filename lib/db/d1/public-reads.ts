import { dialects, jsonTextValues, type SqlDialect } from "./dialect";
import { decodeRow, project, published } from "./projection";
import { POST_SUMMARY_SELECT } from "../post-projections";
import type { D1Executor } from "./transport";

function summaryProjection(dialect: SqlDialect) {
  return project("posts", "p", POST_SUMMARY_SELECT, "public", dialects[dialect])
    .map((column) => `${column.sql} AS "${column.key}"`)
    .join(",");
}

function bounded(value: unknown, fallback: number, maximum: number) {
  const numeric = Number(value ?? fallback);
  return Number.isFinite(numeric)
    ? Math.min(maximum, Math.max(1, Math.trunc(numeric)))
    : fallback;
}

function stringList(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 1000 ||
    !value.every((entry) => typeof entry === "string")
  )
    throw new Error("Invalid public query identifiers");
  return [...new Set(value)];
}

export async function publicTagCounts(db: D1Executor, dialect: SqlDialect) {
  return db.query(`SELECT t.id,t.name,t.slug,t.created_at,count(p.id) AS post_count
    FROM tags t LEFT JOIN post_tags pt ON pt.tag_id=t.id
    LEFT JOIN posts p ON p.id=pt.post_id AND ${published("p", dialects[dialect])}
    GROUP BY t.id,t.name,t.slug,t.created_at ORDER BY t.name,t.id`);
}

export async function relatedPosts(
  db: D1Executor,
  args: Record<string, unknown>,
  dialect: SqlDialect,
) {
  const tagIds = stringList(args.tag_ids ?? []);
  if (typeof args.current_post_id !== "string")
    throw new Error("Invalid current post ID");
  if (!tagIds.length) return [];
  const limit = bounded(args.limit_count, 3, 100);
  const rows = await db.query(
    `WITH ranked AS (
      SELECT p.id,p.published_at,count(*) AS shared_count
      FROM post_tags pt JOIN posts p ON p.id=pt.post_id
      WHERE pt.tag_id IN (SELECT value FROM ${jsonTextValues(dialect)})
        AND p.id<>? AND ${published("p", dialects[dialect])}
      GROUP BY p.id,p.published_at
      ORDER BY shared_count DESC,p.published_at DESC,p.id DESC LIMIT ?
    ) SELECT ${summaryProjection(dialect)} FROM ranked r JOIN posts p ON p.id=r.id
      ORDER BY r.shared_count DESC,p.published_at DESC,p.id DESC`,
    [JSON.stringify(tagIds), args.current_post_id, limit],
  );
  return rows.map(decodeRow);
}

export async function postsByTag(
  db: D1Executor,
  args: Record<string, unknown>,
  dialect: SqlDialect,
) {
  const variants = stringList(args.tag_slugs ?? []);
  if (!variants.length) return { items: [], total: 0 };
  const page = bounded(args.page_number, 1, 2_147_483_647);
  const pageSize = bounded(args.page_size, 10, 100);
  const variantSource =
    dialect === "postgres"
      ? "jsonb_array_elements_text(CAST(CAST(? AS text) AS jsonb)) WITH ORDINALITY AS v(value,position)"
      : "json_each(?) AS v";
  const position =
    dialect === "postgres" ? "v.position" : "CAST(v.key AS INTEGER)";
  const rows = await db.query(
    `WITH target_tag AS (
      SELECT t.id FROM tags t JOIN ${variantSource} ON t.slug=v.value ORDER BY ${position} LIMIT 1
    ), matched AS (
      SELECT p.id,p.published_at FROM post_tags pt JOIN posts p ON p.id=pt.post_id
      WHERE pt.tag_id=(SELECT id FROM target_tag) AND ${published("p", dialects[dialect])}
    ), paged AS (
      SELECT id,published_at FROM matched ORDER BY published_at DESC,id DESC LIMIT ? OFFSET ?
    ) SELECT counts.total AS "__total",${summaryProjection(dialect)}
      FROM (SELECT count(*) AS total FROM matched) counts
      LEFT JOIN paged selected ON TRUE LEFT JOIN posts p ON p.id=selected.id
      ORDER BY p.published_at DESC,p.id DESC`,
    [JSON.stringify(variants), pageSize, (page - 1) * pageSize],
  );
  return {
    total: Number(rows[0]?.__total ?? 0),
    items: rows
      .filter((row) => row.id !== null)
      .map((row) => {
        const post = { ...row };
        delete post.__total;
        return decodeRow(post);
      }),
  };
}
