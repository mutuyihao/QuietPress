import { dialects, type SqlDialect } from "./dialect";

const editColumns = [
  "title",
  "slug",
  "excerpt",
  "content_markdown",
  "cover_image_url",
  "status",
  "seo_title",
  "seo_description",
  "canonical_url",
  "noindex",
  "reading_time_minutes",
  "published_at",
  "author_id",
];
const sqliteUuid =
  "lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-' || substr('89ab',1+(abs(random()%4)),1) || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))";

/** Version 3 only. Keep the original schema catalog and migrations immutable. */
export function postWriteSchema(dialect: SqlDialect): string[] {
  const now = dialects[dialect].utcNow;
  const common = [
    `CREATE TABLE post_write_operations (
      editor_id TEXT NOT NULL, request_id TEXT NOT NULL, request_hash TEXT NOT NULL,
      post_id TEXT NOT NULL, attempt_token TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','committed','conflict','not_found')),
      result_version TEXT, result_slug TEXT, created_at TEXT NOT NULL DEFAULT (${now}),
      PRIMARY KEY(editor_id,request_id)
    )`,
  ];
  if (dialect === "postgres") {
    const changed = `ROW(${editColumns.map((c) => `NEW.${c}`).join(",")}) IS DISTINCT FROM ROW(${editColumns.map((c) => `OLD.${c}`).join(",")})`;
    return [
      "ALTER TABLE posts ADD COLUMN content_version TEXT NOT NULL DEFAULT (gen_random_uuid()::text)",
      ...common,
      "DROP TRIGGER IF EXISTS touch_updated_at ON posts",
      `CREATE FUNCTION quietpress.update_post_content_version() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF ${changed} THEN
          NEW.content_version := gen_random_uuid()::text;
          IF NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN NEW.updated_at := ${now}; END IF;
        END IF; RETURN NEW; END $$`,
      "CREATE TRIGGER posts_content_version BEFORE UPDATE ON posts FOR EACH ROW EXECUTE FUNCTION quietpress.update_post_content_version()",
      `CREATE FUNCTION quietpress.update_tagged_post_version() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF TG_OP <> 'INSERT' THEN UPDATE quietpress.posts SET content_version=gen_random_uuid()::text WHERE id=OLD.post_id; END IF;
          IF TG_OP <> 'DELETE' THEN UPDATE quietpress.posts SET content_version=gen_random_uuid()::text WHERE id=NEW.post_id; END IF;
          RETURN NULL;
        END $$`,
      "CREATE TRIGGER post_tags_content_version AFTER INSERT OR UPDATE OR DELETE ON post_tags FOR EACH ROW EXECUTE FUNCTION quietpress.update_tagged_post_version()",
    ];
  }
  const changed = editColumns
    .map((c) => `NEW.${c} IS NOT OLD.${c}`)
    .join(" OR ");
  return [
    "ALTER TABLE posts ADD COLUMN content_version TEXT NOT NULL DEFAULT ''",
    ...common,
    // The historical touch trigger would change imported timestamps during backfill.
    "DROP TRIGGER IF EXISTS posts_touch",
    `UPDATE posts SET content_version=${sqliteUuid}`,
    `CREATE TRIGGER posts_initial_version AFTER INSERT ON posts BEGIN UPDATE posts SET content_version=${sqliteUuid} WHERE id=NEW.id; END`,
    `CREATE TRIGGER posts_content_version AFTER UPDATE ON posts WHEN ${changed} BEGIN
       UPDATE posts SET content_version=${sqliteUuid}, updated_at=CASE WHEN NEW.updated_at=OLD.updated_at THEN ${now} ELSE NEW.updated_at END WHERE id=NEW.id;
     END`,
    ...["INSERT", "DELETE", "UPDATE"].map((operation) => {
      const ids =
        operation === "UPDATE"
          ? "OLD.post_id,NEW.post_id"
          : `${operation === "INSERT" ? "NEW" : "OLD"}.post_id`;
      return `CREATE TRIGGER post_tags_version_${operation.toLowerCase()} AFTER ${operation} ON post_tags BEGIN
        UPDATE posts SET content_version=${sqliteUuid} WHERE id IN (${ids});
      END`;
    }),
  ];
}
