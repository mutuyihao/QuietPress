import {
  backupDataSchema,
  BACKUP_TABLES,
  MAX_BACKUP_ROWS,
  oversizedBackupTable,
} from "@/lib/backup/schema";
import type { D1Executor, D1Statement } from "./transport";
import type { SqlDialect } from "./dialect";

export async function exportSqlBackup(
  db: D1Executor,
  dialect: SqlDialect,
  omitViewEvents = false,
) {
  const statements: D1Statement[] = [];
  if (dialect === "postgres")
    statements.push({ sql: "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ" });
  statements.push({ sql: "SELECT * FROM site_settings WHERE id='main'" });
  const tables = BACKUP_TABLES.filter(
    (table) => !omitViewEvents || table !== "view_events",
  );
  for (const table of tables)
    statements.push({
      sql: `SELECT * FROM ${table} LIMIT ${MAX_BACKUP_ROWS + 1}`,
    });
  const results = await db.batch(statements);
  if (dialect === "postgres") results.shift();
  const [settings] = results.shift()!;
  const snapshot = {
    settings,
    ...(omitViewEvents ? { view_events: [], view_events_omitted: true } : {}),
    ...Object.fromEntries(
      tables.map((table, index) => [table, results[index]]),
    ),
  };
  const table = oversizedBackupTable(snapshot);
  if (table)
    throw Object.assign(new Error("Backup table row limit exceeded"), {
      code: `BACKUP_ROW_LIMIT:${table}`,
    });
  return backupDataSchema.parse(snapshot);
}

export async function restoreSqlBackup(
  db: D1Executor,
  payload: unknown,
  editorId: string,
  dialect: SqlDialect,
) {
  const data = backupDataSchema.parse(payload);
  const statements: D1Statement[] = [];
  if (dialect === "postgres")
    statements.push({
      sql: `LOCK TABLE ${BACKUP_TABLES.join(",")} IN EXCLUSIVE MODE`,
    });
  // The NOT NULL assertion is inside the transaction: concurrent imports cannot both
  // pass an earlier preflight and silently mix two sites. It writes nothing on success.
  statements.push({
    sql: `INSERT INTO post_tags(post_id,tag_id) SELECT NULL,NULL WHERE ${BACKUP_TABLES.map((table) => `EXISTS(SELECT 1 FROM ${table})`).join(" OR ")}`,
  });
  const convert = (value: unknown) =>
    typeof value === "boolean"
      ? Number(value)
      : value && typeof value === "object"
        ? JSON.stringify(value)
        : value;
  const settings = Object.entries(data.settings).filter(
    ([key]) => key !== "base_url",
  );
  statements.push({
    sql: `UPDATE site_settings SET ${settings.map(([key]) => `${key}=?`).join(",")} WHERE id='main'`,
    params: settings.map(([, value]) => convert(value)),
  });
  for (const table of [
    "tags",
    "posts",
    "post_tags",
    "comments",
    "post_revisions",
    "post_slug_redirects",
    "newsletter_subscribers",
    "view_events",
  ] as const) {
    const source =
      table === "post_revisions"
        ? [...data[table]].sort((a, b) =>
            a.created_at.localeCompare(b.created_at),
          )
        : data[table];
    for (const row of source) {
      const record: Record<string, unknown> = { ...row };
      if (table === "posts") record.author_id = editorId;
      if (table === "post_revisions") record.created_by = editorId;
      if (table === "comments") record.parent_id = null;
      const entries = Object.entries(record);
      statements.push({
        sql: `INSERT INTO ${table}(${entries.map(([key]) => key).join(",")}) VALUES(${entries.map(() => "?").join(",")})`,
        params: entries.map(([, value]) => convert(value)),
      });
    }
  }
  for (const comment of data.comments)
    if (comment.parent_id)
      statements.push({
        sql: "UPDATE comments SET parent_id=? WHERE id=?",
        params: [comment.parent_id, comment.id],
      });
  await db.batch(statements);
  return Object.fromEntries(
    BACKUP_TABLES.map((table) => [table, data[table].length]),
  );
}
