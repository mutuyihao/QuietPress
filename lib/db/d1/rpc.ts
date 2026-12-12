import { mutateSelectedPosts } from "./selected-posts";
import { randomUUID } from "node:crypto";
import { dialects, jsonTextValues, type SqlDialect } from "./dialect";
import { mcpAnalytics, mutateWithReceipt } from "./mcp-mutations";
import { importD1Package } from "./import";
import { exportSqlBackup, restoreSqlBackup } from "./backup";
import { readPostWriteReceipt, writePost } from "./post-write";
import { importWithReceipt, readImportReceipt } from "./import-receipts";
import type { D1Executor } from "./transport";
import { decodeRow, project, type Row } from "./projection";
import { POST_SUMMARY_COLUMNS, POST_SUMMARY_SELECT } from "../post-projections";
import { publicTagCounts, relatedPosts, postsByTag } from "./public-reads";

type Access = "public" | "admin" | "service";
type Args = Record<string, unknown>;
function visiblePost(dialect: SqlDialect) {
  return `p.status = 'published' AND p.published_at <= ${dialects[dialect].utcNow}`;
}
const postColumns = [
  "title",
  "slug",
  "excerpt",
  "content_markdown",
  "cover_image_url",
  "seo_title",
  "seo_description",
  "canonical_url",
  "noindex",
  "reading_time_minutes",
];

function boundedNumber(input: unknown, fallback: number, max: number) {
  const value = Number(input ?? fallback);
  return Number.isFinite(value)
    ? Math.min(max, Math.max(1, Math.trunc(value)))
    : fallback;
}

function fieldsOf(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Args)
    : {};
}
function editableEntries(fields: Args) {
  return Object.entries(fields)
    .filter(([key]) => postColumns.includes(key))
    .map(
      ([key, value]) =>
        [
          key,
          key === "noindex" && typeof value === "boolean"
            ? Number(value)
            : value,
        ] as const,
    );
}
function stringsOf(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((id) => typeof id === "string"))
    throw new Error("Expected a list of IDs");
  return [...new Set(value)];
}
function requireEditor(
  access: Access,
  userId: string | undefined,
  requested: unknown,
) {
  if (
    typeof requested !== "string" ||
    !requested ||
    (access !== "service" && userId !== requested)
  )
    throw new Error("Unauthorized editor");
  return requested;
}

function publicationDate(status: unknown, fields: Args, nowSql: string) {
  if (status === "published")
    return {
      sql: `CASE WHEN status <> 'published' OR published_at IS NULL THEN ${nowSql} ELSE published_at END`,
      params: [],
    };
  if (Object.hasOwn(fields, "published_at"))
    return { sql: "?", params: [fields.published_at] };
  return { sql: "published_at", params: [] };
}

async function savePost(
  db: D1Executor,
  args: Args,
  editorId: string,
  dialect: SqlDialect,
) {
  const nowSql = dialects[dialect].utcNow;
  if (typeof args.post_id !== "string" || typeof args.is_new !== "boolean")
    throw new Error("Invalid post mutation");
  const id = args.post_id;
  const fields = fieldsOf(args.post_fields);
  const entries = editableEntries(fields);
  const values = entries.map(([, v]) => v);
  const columns = entries.map(([k]) => k);
  const statements: { sql: string; params: unknown[] }[] = [];
  const add = (sql: string, params: unknown[]) =>
    statements.push({ sql, params });
  if (args.is_new) {
    const status = fields.status ?? "draft";
    add(
      `INSERT INTO posts (id, ${columns.join(", ")}, author_id, status, published_at) VALUES (?, ${columns.map(() => "?").join(", ")}, ?, ?, ?)`,
      [
        id,
        ...values,
        editorId,
        status,
        status === "published"
          ? new Date().toISOString()
          : (fields.published_at ?? null),
      ],
    );
  } else {
    if (dialect === "postgres")
      add("SELECT id FROM posts WHERE id=? FOR UPDATE", [id]);
    if (Object.hasOwn(fields, "slug")) {
      add(
        "INSERT INTO post_slug_redirects (id, post_id, slug) SELECT ?, id, slug FROM posts WHERE id = ? AND slug <> ? ON CONFLICT(slug) DO NOTHING",
        [randomUUID(), id, fields.slug],
      );
    }
    const assignments = columns.map((k) => `${k} = ?`);
    if (Object.hasOwn(fields, "status")) {
      assignments.push("status = ?");
      values.push(fields.status);
    }
    const date = publicationDate(fields.status, fields, nowSql);
    add(
      `UPDATE posts SET ${[...assignments, `published_at = ${date.sql}`, `updated_at = ${nowSql}`].join(", ")} WHERE id = ?`,
      [...values, ...date.params, id],
    );
  }
  if (args.tag_ids != null) {
    const ids = stringsOf(args.tag_ids);
    add("DELETE FROM post_tags WHERE post_id = ?", [id]);
    if (ids.length)
      add(
        `INSERT INTO post_tags (post_id, tag_id) SELECT ?, value FROM ${jsonTextValues(dialect)}`,
        [id, JSON.stringify(ids)],
      );
  }
  // VALUES with scalar subqueries deliberately fails the NOT NULL constraints if the post was deleted.
  add(
    "INSERT INTO post_revisions (id, post_id, title, content_markdown, excerpt, created_by) VALUES (?, ?, (SELECT title FROM posts WHERE id=?), (SELECT content_markdown FROM posts WHERE id=?), (SELECT excerpt FROM posts WHERE id=?), ?)",
    [randomUUID(), id, id, id, id, editorId],
  );
  await db.batch(statements);
  return id;
}

interface CommentNode extends Record<string, unknown> {
  children: CommentNode[];
}
async function commentTree(db: D1Executor, args: Args, dialect: SqlDialect) {
  const rows = await db.query(
    `SELECT c.id, c.post_id, c.parent_id, c.author_name, c.content, c.created_at FROM comments c JOIN posts p ON p.id = c.post_id WHERE c.post_id = ? AND c.status = 'approved' AND ${visiblePost(dialect)} ORDER BY c.created_at, c.id`,
    [args.target_post_id],
  );
  const roots: CommentNode[] = [];
  const nodes = new Map(
    rows.map((row) => [row.id, { ...row, children: [] } as CommentNode]),
  );
  for (const [id, node] of nodes) {
    if (!node.parent_id) roots.push(node);
    else if (node.parent_id !== id)
      nodes.get(node.parent_id)?.children.push(node);
  }
  return roots;
}

async function rateLimit(db: D1Executor, args: Args) {
  if (typeof args.rate_key !== "string" || !args.rate_key.trim())
    throw new Error("rate_key is required");
  const window = boundedNumber(args.window_seconds, 60, 86400);
  const limit = boundedNumber(args.max_requests, 5, 100000);
  const now = Date.now();
  const iso = new Date(now).toISOString();
  const [, records] = await db.batch([
    {
      sql: "DELETE FROM rate_limits WHERE reset_at <= ?",
      params: [new Date(now - 600000).toISOString()],
    },
    {
      sql: `INSERT INTO rate_limits (key,count,reset_at) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN rate_limits.reset_at <= ? THEN 1 ELSE rate_limits.count+1 END, reset_at=CASE WHEN rate_limits.reset_at <= ? THEN excluded.reset_at ELSE rate_limits.reset_at END RETURNING count,reset_at`,
      params: [
        args.rate_key,
        new Date(now + window * 1000).toISOString(),
        iso,
        iso,
      ],
    },
  ]);
  const row = records[0];
  const count = Number(row.count);
  return [
    {
      allowed: count <= limit,
      remaining: Math.max(0, limit - count),
      reset_at: row.reset_at,
      retry_after:
        count <= limit
          ? 0
          : Math.max(
              1,
              Math.ceil((Date.parse(String(row.reset_at)) - now) / 1000),
            ),
    },
  ];
}

async function adminPostPage(db: D1Executor, args: Args, dialect: SqlDialect) {
  const query = String(args.search_query ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  const status = String(args.filter_status ?? "all");
  const statuses = ["draft", "scheduled", "published", "archived"] as const;
  if (status !== "all" && !statuses.some((value) => value === status))
    throw new Error("Invalid post status");
  const page = boundedNumber(args.page_number, 1, 2_147_483_647);
  const pageSize = boundedNumber(args.page_size, 50, 100);
  const pattern = `%${query.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
  const sql = dialects[dialect];
  const postObject = `${sql.jsonObject}(${project(
    "posts",
    "p",
    POST_SUMMARY_SELECT,
    "admin",
    sql,
  )
    .map(
      (column) =>
        `'${column.key}',${column.nested ? sql.jsonValue(column.sql) : column.sql}`,
    )
    .join(",")})`;
  // The page and all status counts share one snapshot. EXISTS avoids duplicate
  // articles when multiple tag names match, without fetching tag IDs into JS.
  const [result] = await db.query(
    `WITH matched AS (
       SELECT ${POST_SUMMARY_COLUMNS.map((column) => `p.${column}`).join(",")} FROM posts p WHERE (? = '' OR p.title ${sql.caseInsensitiveLike} ? ESCAPE '\\'
         OR coalesce(p.excerpt,'') ${sql.caseInsensitiveLike} ? ESCAPE '\\'
         OR EXISTS(SELECT 1 FROM post_tags pt JOIN tags t ON t.id=pt.tag_id
           WHERE pt.post_id=p.id AND t.name ${sql.caseInsensitiveLike} ? ESCAPE '\\'))
     ), paged AS (
       SELECT * FROM matched WHERE (? = 'all' OR status = ?)
       ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?
     ) SELECT
       (SELECT ${sql.aggregateArray(`${sql.jsonObject}('status',status,'count',n)`)}
        FROM (SELECT status,count(*) AS n FROM matched GROUP BY status) counts) AS counts,
       (SELECT ${sql.aggregateArray(postObject)} FROM paged p) AS items`,
    [
      query,
      pattern,
      pattern,
      pattern,
      status,
      status,
      pageSize,
      (page - 1) * pageSize,
    ],
  );
  const counts = (
    typeof result.counts === "string"
      ? JSON.parse(result.counts)
      : result.counts
  ) as { status: string; count: number }[];
  const rawItems = (
    typeof result.items === "string" ? JSON.parse(result.items) : result.items
  ) as Row[];
  const statusCounts = {
    all: 0,
    draft: 0,
    scheduled: 0,
    published: 0,
    archived: 0,
  };
  for (const key of statuses) {
    statusCounts[key] = Number(
      counts.find((row) => row.status === key)?.count ?? 0,
    );
    statusCounts.all += statusCounts[key];
  }
  const items = rawItems.map(decodeRow).sort((a, b) => {
    const left = String(a.updated_at),
      right = String(b.updated_at);
    if (left !== right) return left < right ? 1 : -1;
    return String(a.id) < String(b.id)
      ? 1
      : String(a.id) > String(b.id)
        ? -1
        : 0;
  });
  return {
    items,
    total: statusCounts[status as keyof typeof statusCounts],
    statusCounts,
  };
}

export async function executeD1Rpc(
  db: D1Executor,
  access: Access,
  userId: string | undefined,
  name: string,
  args: Args,
  dialect: SqlDialect = "sqlite",
): Promise<unknown> {
  const nowSql = dialects[dialect].utcNow;
  switch (name) {
    case "quietpress_public_tag_counts":
      return publicTagCounts(db, dialect);
    case "quietpress_related_posts":
      return relatedPosts(db, args, dialect);
    case "quietpress_posts_by_tag":
      return postsByTag(db, args, dialect);
    case "search_posts": {
      const query = String(args.search_query ?? "")
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 200);
      const pattern = `%${query.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
      return db.query(
        `SELECT id,title,slug,excerpt,created_at,published_at FROM posts p WHERE ${visiblePost(dialect)} AND (title ${dialects[dialect].caseInsensitiveLike} ? ESCAPE '\\' OR coalesce(excerpt,'') ${dialects[dialect].caseInsensitiveLike} ? ESCAPE '\\') ORDER BY published_at DESC, created_at DESC, id LIMIT ?`,
        [pattern, pattern, boundedNumber(args.limit_count, 50, 100)],
      );
    }
    case "get_public_comment_tree":
      return commentTree(db, args, dialect);
    case "get_comment_counts":
      return db.query(
        `SELECT c.post_id, count(*) AS count FROM comments c JOIN posts p ON p.id = c.post_id WHERE ${visiblePost(dialect)} AND c.status = 'approved' AND c.post_id IN (SELECT value FROM ${jsonTextValues(dialect)}) GROUP BY c.post_id`,
        [JSON.stringify(stringsOf(args.post_ids))],
      );
    case "increment_post_views":
      return (
        (
          await db.query(
            `UPDATE posts AS p SET views_count=views_count+1 WHERE p.id=? AND ${visiblePost(dialect)} RETURNING id`,
            [args.post_id],
          )
        ).length > 0
      );
    case "check_rate_limit": {
      if (access !== "service") throw new Error("Unauthorized");
      return rateLimit(db, args);
    }
  }
  if (access === "public") throw new Error("Unauthorized");
  switch (name) {
    case "quietpress_mutate_selected_posts":
      return mutateSelectedPosts(db, args, dialect);
    case "quietpress_mcp_mutation":
      return mutateWithReceipt(
        db,
        args,
        requireEditor(access, userId, args.editor_id),
        dialect,
      );
    case "quietpress_mcp_analytics":
      return mcpAnalytics(db);
    case "quietpress_admin_posts":
      return adminPostPage(db, args, dialect);
    case "quietpress_export_backup":
      return exportSqlBackup(db, dialect);
    case "quietpress_export_backup_without_view_events":
      return exportSqlBackup(db, dialect, true);
    case "quietpress_save_post_v2":
      return writePost(
        db,
        args,
        requireEditor(access, userId, args.editor_id),
        dialect,
      );
    case "quietpress_post_write_receipt":
      return readPostWriteReceipt(
        db,
        args,
        requireEditor(access, userId, args.editor_id),
      );
    case "quietpress_import_v2":
      return importWithReceipt(
        db,
        args,
        requireEditor(access, userId, args.editor_id),
        dialect,
      );
    case "quietpress_import_receipt":
      return readImportReceipt(
        db,
        args,
        requireEditor(access, userId, args.editor_id),
      );
    case "quietpress_restore_backup":
      return restoreSqlBackup(
        db,
        args.payload,
        requireEditor(access, userId, args.editor_id),
        dialect,
      );
    case "get_daily_views":
      return db.query(
        "SELECT substr(viewed_at, 1, 10) AS view_date, count(*) AS count FROM view_events WHERE substr(viewed_at, 1, 10) BETWEEN ? AND ? GROUP BY substr(viewed_at, 1, 10) ORDER BY view_date",
        [args.start_date, args.end_date],
      );
    case "get_top_posts_daily":
      return db.query(
        "SELECT v.post_id, p.title AS post_title, count(*) AS view_count FROM view_events v JOIN posts p ON p.id=v.post_id WHERE substr(v.viewed_at, 1, 10) BETWEEN ? AND ? GROUP BY v.post_id,p.title ORDER BY view_count DESC, v.post_id LIMIT ?",
        [
          args.start_date,
          args.end_date,
          boundedNumber(args.limit_count, 10, 100),
        ],
      );
    case "get_admin_post_summary": {
      const [totals, topPosts] = await db.batch([
        {
          sql: 'SELECT count(*) AS "totalPosts", coalesce(sum(views_count),0) AS "totalViews", count(*) FILTER (WHERE status=\'draft\') AS "draftsCount", (SELECT count(*) FROM tags) AS "totalTags" FROM posts',
        },
        {
          sql: "SELECT id,title,slug,views_count FROM posts ORDER BY views_count DESC, updated_at DESC, id DESC LIMIT 5",
        },
      ]);
      return { ...totals[0], topPosts };
    }
    case "quietpress_update_post_status_rows":
    case "quietpress_update_post_status": {
      const fields = fieldsOf(args.post_fields);
      const entries = editableEntries(fields);
      const date = publicationDate(args.next_status, {}, nowSql);
      const changed = await db.query(
        `UPDATE posts SET ${[...entries.map(([k]) => `${k} = ?`), "status = ?", `published_at = ${date.sql}`, `updated_at = ${nowSql}`].join(", ")} WHERE id IN (SELECT value FROM ${jsonTextValues(dialect)}) AND (status <> ? OR (? = 'published' AND published_at IS NULL) OR ? = 1) RETURNING id,slug`,
        [
          ...entries.map(([, v]) => v),
          args.next_status,
          JSON.stringify(stringsOf(args.post_ids)),
          args.next_status,
          args.next_status,
          Number(entries.length > 0),
        ],
      );
      return name === "quietpress_update_post_status_rows" ? changed : null;
    }
    case "quietpress_save_post":
      return savePost(
        db,
        args,
        requireEditor(access, userId, args.editor_id),
        dialect,
      );
    case "import_quietpress_export_v1": {
      if (!userId) throw new Error("Import requires an authenticated editor");
      return importD1Package(db, args, userId, dialect);
    }
    default:
      throw new Error(`Unknown D1 operation: ${name}`);
  }
}
