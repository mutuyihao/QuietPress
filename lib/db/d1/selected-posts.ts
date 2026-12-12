import { postOperationSchema } from "../selected-posts";
import { dialects, type SqlDialect } from "./dialect";
import type { D1Executor } from "./transport";

export async function mutateSelectedPosts(
  db: D1Executor,
  args: Record<string, unknown>,
  dialect: SqlDialect,
) {
  const operation = postOperationSchema.parse(args.operation);
  const versions = args.targets;
  if (
    !versions ||
    typeof versions !== "object" ||
    Array.isArray(versions) ||
    Object.keys(versions).length > 100 ||
    Object.values(versions).some((v) => typeof v !== "string" || !v)
  )
    throw new Error("Invalid post versions");

  const encoded = JSON.stringify(versions);
  const now = dialects[dialect].utcNow;
  const targets =
    dialect === "postgres"
      ? "jsonb_each_text(CAST(CAST(? AS text) AS jsonb))"
      : "json_each(?)";
  const matches = `(id, content_version) IN (SELECT key, value FROM ${targets})`;
  // Lock in stable order on PostgreSQL. SQLite/D1 serialize the whole batch.
  // Also check the selected version in the write itself, never just in JS.
  const [current, changed] = await db.batch([
    {
      sql: `SELECT id,content_version FROM posts WHERE id IN (SELECT key FROM ${targets})
        ORDER BY id ${dialect === "postgres" ? "FOR UPDATE" : ""}`,
      params: [encoded],
    },
    operation === "delete"
      ? {
          sql: `DELETE FROM posts WHERE ${matches} RETURNING id,slug`,
          params: [encoded],
        }
      : {
          sql: `UPDATE posts SET status=?, updated_at=${now},
          published_at=CASE WHEN ?='published' THEN ${now} ELSE published_at END
          WHERE ${matches} AND (status<>? OR (?='published' AND published_at IS NULL))
          RETURNING id,slug`,
          params: [operation, operation, encoded, operation, operation],
        },
  ]);

  const before = new Map(current.map((row) => [row.id, row.content_version]));
  const result = new Map(changed.map((row) => [row.id, row.slug]));
  return Object.entries(versions).map(([id, version]) => {
    if (result.has(id)) return { id, slug: result.get(id), outcome: "changed" };
    if (!before.has(id)) return { id, outcome: "missing" };
    return {
      id,
      outcome: before.get(id) === version ? "unchanged" : "conflict",
    };
  });
}
