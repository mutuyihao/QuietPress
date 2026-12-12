import { randomUUID } from "node:crypto";
import { dialects, jsonTextValues, type SqlDialect } from "./dialect";
import type { D1Executor, D1Statement } from "./transport";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const columns = [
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

export type PostWriteResult =
  | {
      ok: true;
      postId: string;
      slug: string;
      contentVersion: string;
      replayed: boolean;
    }
  | {
      ok: false;
      code: "POST_CONFLICT" | "POST_NOT_FOUND" | "REQUEST_ID_REUSED";
    };

export async function readPostWriteReceipt(
  db: D1Executor,
  args: Record<string, unknown>,
  editorId: string,
): Promise<PostWriteResult | null> {
  const requestId = args.request_id;
  const hash = args.request_hash;
  if (
    typeof requestId !== "string" ||
    !uuid.test(requestId) ||
    typeof hash !== "string" ||
    !/^[0-9a-f]{64}$/.test(hash)
  )
    throw new Error("Invalid post write receipt request");
  const [row] = await db.query(
    "SELECT request_hash,post_id,state,result_version,result_slug FROM post_write_operations WHERE editor_id=? AND request_id=?",
    [editorId, requestId.toLowerCase()],
  );
  if (!row) return null;
  if (row.request_hash !== hash)
    return { ok: false, code: "REQUEST_ID_REUSED" };
  if (row.state === "conflict") return { ok: false, code: "POST_CONFLICT" };
  if (row.state === "not_found") return { ok: false, code: "POST_NOT_FOUND" };
  if (
    row.state !== "committed" ||
    typeof row.result_version !== "string" ||
    !row.result_version ||
    typeof row.result_slug !== "string"
  )
    throw new Error("Post write receipt incomplete");
  return {
    ok: true,
    postId: String(row.post_id),
    slug: row.result_slug,
    contentVersion: row.result_version,
    replayed: true,
  };
}

/** All preconditions, content changes and the durable receipt share one batch. */
export async function writePost(
  db: D1Executor,
  args: Record<string, unknown>,
  editorId: string,
  dialect: SqlDialect,
): Promise<PostWriteResult> {
  const {
    post_id: postId,
    request_id: requestId,
    request_hash: hash,
    is_new: isNew,
    expected_version: expected,
  } = args;
  if (
    typeof postId !== "string" ||
    !postId ||
    typeof requestId !== "string" ||
    !uuid.test(requestId) ||
    typeof hash !== "string" ||
    !/^[0-9a-f]{64}$/.test(hash) ||
    typeof isNew !== "boolean" ||
    (isNew
      ? expected != null || postId !== requestId
      : typeof expected !== "string" || !uuid.test(expected))
  )
    throw new Error("Invalid post write protocol");
  if (
    !args.post_fields ||
    typeof args.post_fields !== "object" ||
    Array.isArray(args.post_fields)
  )
    throw new Error("Invalid post fields");
  const fields = args.post_fields as Record<string, unknown>;
  if (
    args.tag_ids != null &&
    (!Array.isArray(args.tag_ids) ||
      !args.tag_ids.every((id) => typeof id === "string"))
  )
    throw new Error("Invalid tag IDs");
  const tags =
    args.tag_ids == null ? null : [...new Set(args.tag_ids as string[])];
  const entries = Object.entries(fields)
    .filter(([key]) => columns.includes(key))
    .map(
      ([key, value]) =>
        [
          key,
          key === "noindex" && typeof value === "boolean"
            ? Number(value)
            : value,
        ] as const,
    );
  if (
    isNew &&
    !["title", "slug", "content_markdown"].every(
      (key) => typeof fields[key] === "string",
    )
  )
    throw new Error("Incomplete post fields");
  const attempt = randomUUID();
  const now = dialects[dialect].utcNow;
  const statements: D1Statement[] = [];
  const add = (sql: string, params: unknown[] = []) =>
    statements.push({ sql, params });
  // PostgreSQL row locks serialize different requests for the same article.
  // SQLite/D1 serialize writes across the complete atomic batch.
  if (!isNew && dialect === "postgres")
    add("SELECT id FROM posts WHERE id=? FOR UPDATE", [postId]);
  // D1 can collapse constraint errors into a generic transport failure.
  // Missing tags must reject a fresh operation, but never hide a prior receipt.
  const checkTags = dialect === "sqlite" && tags?.length;
  const unavailable =
    "EXISTS (SELECT 1 FROM json_each(?) t WHERE NOT EXISTS(SELECT 1 FROM tags WHERE tags.id=t.value))";
  add(
    `INSERT INTO post_write_operations(editor_id,request_id,request_hash,post_id,attempt_token,state)
       SELECT ?,?,?,?,?,CASE WHEN ?=1 THEN 'pending' WHEN NOT EXISTS(SELECT 1 FROM posts WHERE id=?) THEN 'not_found' WHEN EXISTS(SELECT 1 FROM posts WHERE id=? AND content_version=?) THEN 'pending' ELSE 'conflict' END
       WHERE ${checkTags ? "NOT " + unavailable : "true"}
       ON CONFLICT(editor_id,request_id) DO NOTHING`,
    [
      editorId,
      requestId,
      hash,
      postId,
      attempt,
      Number(isNew),
      postId,
      postId,
      expected ?? null,
      ...(checkTags ? [JSON.stringify(tags)] : []),
    ],
  );
  const guard =
    "EXISTS(SELECT 1 FROM post_write_operations WHERE editor_id=? AND request_id=? AND attempt_token=? AND state='pending')";
  const guardParams = [editorId, requestId, attempt];
  if (isNew) {
    const names = entries.map(([key]) => key);
    const status = fields.status ?? "draft";
    add(
      `INSERT INTO posts(id,${names.join(",")},author_id,status,published_at) SELECT ?,${names.map(() => "?").join(",")},?,?,? WHERE ${guard}`,
      [
        postId,
        ...entries.map(([, value]) => value),
        editorId,
        status,
        status === "published"
          ? new Date().toISOString()
          : (fields.published_at ?? null),
        ...guardParams,
      ],
    );
  } else {
    if (Object.hasOwn(fields, "slug"))
      add(
        `INSERT INTO post_slug_redirects(id,post_id,slug) SELECT ?,id,slug FROM posts WHERE id=? AND slug<>? AND ${guard} ON CONFLICT(slug) DO NOTHING`,
        [randomUUID(), postId, fields.slug, ...guardParams],
      );
    const assignments = entries.map(([key]) => `${key}=?`);
    const values = entries.map(([, value]) => value);
    if (Object.hasOwn(fields, "status")) {
      assignments.push("status=?");
      values.push(fields.status);
    }
    if (fields.status === "published")
      assignments.push(
        `published_at=CASE WHEN status<>'published' OR published_at IS NULL THEN ${now} ELSE published_at END`,
      );
    else if (Object.hasOwn(fields, "published_at")) {
      assignments.push("published_at=?");
      values.push(fields.published_at);
    }
    // The timestamp itself does not change the content version.
    assignments.push(`updated_at=${now}`);
    add(`UPDATE posts SET ${assignments.join(",")} WHERE id=? AND ${guard}`, [
      ...values,
      postId,
      ...guardParams,
    ]);
  }
  if (tags !== null) {
    add(`DELETE FROM post_tags WHERE post_id=? AND ${guard}`, [
      postId,
      ...guardParams,
    ]);
    if (tags.length)
      add(
        `INSERT INTO post_tags(post_id,tag_id) SELECT ?,value FROM ${jsonTextValues(dialect)} WHERE ${guard}`,
        [postId, JSON.stringify(tags), ...guardParams],
      );
  }
  add(
    `INSERT INTO post_revisions(id,post_id,title,content_markdown,excerpt,created_by) SELECT ?,id,title,content_markdown,excerpt,? FROM posts WHERE id=? AND ${guard}`,
    [randomUUID(), editorId, postId, ...guardParams],
  );
  add(
    `UPDATE post_write_operations SET state='committed',result_version=(SELECT content_version FROM posts WHERE id=?),result_slug=(SELECT slug FROM posts WHERE id=?) WHERE editor_id=? AND request_id=? AND attempt_token=? AND state='pending'`,
    [postId, postId, ...guardParams],
  );
  add(
    "SELECT request_hash,post_id,attempt_token,state,result_version,result_slug FROM post_write_operations WHERE editor_id=? AND request_id=?",
    [editorId, requestId],
  );
  const results = await db.batch(statements);
  const row = results.at(-1)?.[0];
  if (!row && checkTags && results.length === statements.length) {
    // No receipt in this completed batch means the tag precondition prevented
    // the guarded INSERT (and therefore every side effect).
    throw Object.assign(new Error("Selected tags are unavailable"), {
      code: "23503",
    });
  }
  if (!row) throw new Error("Post write receipt missing");
  if (row.request_hash !== hash)
    return { ok: false, code: "REQUEST_ID_REUSED" };
  if (row.state === "conflict") return { ok: false, code: "POST_CONFLICT" };
  if (row.state === "not_found") return { ok: false, code: "POST_NOT_FOUND" };
  if (
    row.state !== "committed" ||
    typeof row.result_version !== "string" ||
    !row.result_version ||
    typeof row.result_slug !== "string"
  )
    throw new Error("Post write receipt incomplete");
  return {
    ok: true,
    postId: String(row.post_id),
    slug: row.result_slug,
    contentVersion: row.result_version,
    replayed: row.attempt_token !== attempt,
  };
}
