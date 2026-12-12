import { randomUUID } from "node:crypto";
import { z } from "zod";
import { mcpMutation } from "@/lib/mcp/mutation-schema";
import { dialects, type SqlDialect } from "./dialect";
import type { D1Executor, D1Statement } from "./transport";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const request = z.object({
  operation_id: digest,
  request_hash: digest,
  command: mcpMutation,
});

/** The claim, precondition, mutation and result share one atomic D1 / SQL batch. */
export async function mutateWithReceipt(
  db: D1Executor,
  args: Record<string, unknown>,
  editor: string,
  dialect: SqlDialect,
) {
  const { operation_id, request_hash, command } = request.parse(args);
  const now = dialects[dialect].utcNow;
  const attempt = randomUUID();
  const steps: D1Statement[] = [];
  const add = (sql: string, ...params: unknown[]) =>
    steps.push({ sql, params });
  const key = [editor, operation_id];
  const claim = [...key, attempt];
  const mine = "editor_id=? AND operation_id=? AND attempt_id=?";
  const guard = `EXISTS(SELECT 1 FROM mcp_mutations WHERE ${mine} AND code IS NULL)`;
  add(
    "INSERT INTO mcp_mutations(editor_id,operation_id,request_hash,attempt_id) VALUES(?,?,?,?) ON CONFLICT(editor_id,operation_id) DO NOTHING",
    ...key,
    request_hash,
    attempt,
  );
  if (command.action === "update_site_settings") {
    const entries = Object.entries(command.patch);
    const names = entries.map(([name]) => name);
    const values = entries.map(([, v]) =>
      typeof v === "boolean"
        ? Number(v)
        : v && typeof v === "object"
          ? JSON.stringify(v)
          : v,
    );
    add(
      `INSERT INTO site_settings(id,${names.join(",")},updated_at) SELECT 'main',${names.map(() => "?").join(",")},${now} WHERE ${guard}
       ON CONFLICT(id) DO UPDATE SET ${names.map((name) => name + "=excluded." + name).join(",")},updated_at=excluded.updated_at`,
      ...values,
      ...claim,
    );
  } else {
    const { id, action } = command;
    const table =
      action === "delete_tag"
        ? "tags"
        : action === "delete_comment"
          ? "comments"
          : "posts";
    if (dialect === "postgres")
      add(
        `SELECT id FROM ${table} WHERE id=? AND ${guard} FOR UPDATE`,
        id,
        ...claim,
      );
    if (table === "posts") {
      const expected =
        "expected_version" in command ? command.expected_version : undefined;
      add(
        `UPDATE mcp_mutations SET result_slug=(SELECT slug FROM posts WHERE id=?),
           code=CASE WHEN NOT EXISTS(SELECT 1 FROM posts WHERE id=?) THEN 'POST_NOT_FOUND'
                  WHEN EXISTS(SELECT 1 FROM posts WHERE id=? AND content_version<>coalesce(?,content_version)) THEN 'POST_CONFLICT' END
         WHERE ${mine}`,
        id,
        id,
        id,
        expected ?? null,
        ...claim,
      );
    } else {
      const slug =
        table === "tags"
          ? "SELECT slug FROM tags WHERE id=?"
          : "SELECT p.slug FROM comments c JOIN posts p ON p.id=c.post_id WHERE c.id=?";
      add(
        `UPDATE mcp_mutations SET result_slug=(${slug}) WHERE ${mine}`,
        id,
        ...claim,
      );
    }
    if (action === "publish_post" || action === "archive_post") {
      const status = action === "publish_post" ? "published" : "archived";
      const published = action === "publish_post" ? now : "published_at";
      add(
        `UPDATE posts SET status=?, published_at=${published},updated_at=${now} WHERE id=? AND (status<>? OR (status='published' AND published_at IS NULL)) AND ${guard}`,
        status,
        id,
        status,
        ...claim,
      );
      // SQLite version triggers run after the update, so read the new version in a separate statement.
      add(
        `UPDATE mcp_mutations SET result_version=(SELECT content_version FROM posts WHERE id=?) WHERE ${mine} AND code IS NULL`,
        id,
        ...claim,
      );
    } else {
      add(`DELETE FROM ${table} WHERE id=? AND ${guard}`, id, ...claim);
    }
  }
  add(
    "SELECT request_hash,attempt_id,code,result_slug,result_version FROM mcp_mutations WHERE editor_id=? AND operation_id=?",
    ...key,
  );
  const row = (await db.batch(steps)).at(-1)?.[0];
  if (!row) throw new Error("Missing mutation receipt");
  if (row.request_hash !== request_hash) return { code: "REQUEST_ID_REUSED" };
  if (row.code) return { code: row.code };
  return {
    slug: row.result_slug,
    content_version: row.result_version,
    replayed: row.attempt_id !== attempt,
  };
}

export async function mcpAnalytics(db: D1Executor) {
  const [row] = await db.query(`SELECT p.*, c.* FROM
    (SELECT count(*) AS posts, count(*) FILTER(WHERE status='published') AS published,
     count(*) FILTER(WHERE status='draft') AS draft, count(*) FILTER(WHERE status='scheduled') AS scheduled,
     count(*) FILTER(WHERE status='archived') AS archived,coalesce(sum(views_count),0) AS total_views FROM posts) p
    CROSS JOIN
    (SELECT count(*) AS comments, count(*) FILTER(WHERE status='approved') AS approved,
     count(*) FILTER(WHERE status='pending') AS pending,count(*) FILTER(WHERE status='spam') AS spam FROM comments) c`);
  return row;
}
