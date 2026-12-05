import { dialects, type SqlDialect } from "./dialect";

export function importReceiptSchema(dialect: SqlDialect): string[] {
  return [
    `CREATE TABLE import_operations (
      editor_id TEXT NOT NULL, operation_id TEXT NOT NULL, request_hash TEXT NOT NULL,
      attempt_id TEXT NOT NULL, media_result TEXT NOT NULL, media_provider TEXT,
      state TEXT NOT NULL CHECK(state IN ('pending','committed')),
      settings_imported INTEGER NOT NULL DEFAULT 0,
      tags_created INTEGER NOT NULL DEFAULT 0, tags_reused INTEGER NOT NULL DEFAULT 0,
      tags_updated INTEGER NOT NULL DEFAULT 0, posts_created INTEGER NOT NULL DEFAULT 0,
      posts_overwritten INTEGER NOT NULL DEFAULT 0, posts_skipped INTEGER NOT NULL DEFAULT 0,
      posts_duplicated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (${dialects[dialect].utcNow}),
      PRIMARY KEY(editor_id,operation_id)
    )`,
  ];
}
