import type { D1Executor, D1Statement } from "./d1/transport";
import { dialects, type SqlDialect } from "./d1/dialect";
import { postWriteSchema } from "./d1/post-write-schema";
import { importReceiptSchema } from "./d1/import-receipt-schema";

const ledger = "quietpress_schema_migrations";
interface Migration {
  name: string;
  statements: readonly string[];
}

function applicationMigrations(
  baseline: readonly string[],
  dialect: SqlDialect,
): Migration[] {
  return [
    { name: "core", statements: baseline },
    {
      name: "management_indexes",
      statements: [
        "CREATE INDEX IF NOT EXISTS posts_status_updated ON posts(status,updated_at DESC)",
        "CREATE INDEX IF NOT EXISTS mcp_audit_created ON mcp_oauth_audit_logs(created_at DESC)",
      ],
    },
    { name: "post_write_protocol", statements: postWriteSchema(dialect) },
    { name: "import_receipts", statements: importReceiptSchema(dialect) },
    {
      name: "mcp_mutations",
      statements: [
        `CREATE TABLE mcp_mutations (
        editor_id TEXT NOT NULL, operation_id TEXT NOT NULL, request_hash TEXT NOT NULL, attempt_id TEXT NOT NULL,
        code TEXT, result_slug TEXT, result_version TEXT,
        created_at TEXT NOT NULL DEFAULT (${dialects[dialect].utcNow}),
        PRIMARY KEY(editor_id,operation_id)
      )`,
      ],
    },
  ];
}

async function verifyAppliedStructure(
  db: D1Executor,
  dialect: SqlDialect,
  baseline: readonly string[],
  version: number,
) {
  if (!version) return;
  const checks = baseline.filter(
    (sql) => sql.startsWith("SELECT ") && sql.endsWith("WHERE FALSE"),
  );
  if (version >= 3)
    checks.push(
      "SELECT content_version FROM posts WHERE FALSE",
      "SELECT editor_id,request_id,request_hash,post_id,attempt_token,state,result_version,result_slug,created_at FROM post_write_operations WHERE FALSE",
    );
  if (version >= 4)
    checks.push(
      "SELECT editor_id,operation_id,request_hash,attempt_id,state,media_result,media_provider,settings_imported,tags_created,tags_reused,tags_updated,posts_created,posts_overwritten,posts_skipped,posts_duplicated,created_at FROM import_operations WHERE FALSE",
    );
  if (version >= 5)
    checks.push(
      "SELECT editor_id,operation_id,request_hash,attempt_id,code,result_slug,result_version,created_at FROM mcp_mutations WHERE FALSE",
    );
  try {
    if (checks.length) await db.batch(checks.map((sql) => ({ sql })));
    const requiredIndexes =
      version >= 2 ? ["posts_status_updated", "mcp_audit_created"] : [];
    const requiredTriggers =
      version >= 3
        ? dialect === "postgres"
          ? ["posts_content_version", "post_tags_content_version"]
          : [
              "posts_initial_version",
              "posts_content_version",
              "post_tags_version_insert",
              "post_tags_version_update",
              "post_tags_version_delete",
            ]
        : [];
    if (requiredIndexes.length || requiredTriggers.length) {
      const rows =
        dialect === "postgres"
          ? await db.query(
              "SELECT indexname AS name FROM pg_indexes WHERE schemaname='quietpress' UNION ALL SELECT t.tgname AS name FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='quietpress' AND NOT t.tgisinternal",
            )
          : await db.query(
              "SELECT name FROM sqlite_master WHERE type IN ('index','trigger')",
            );
      const present = new Set(rows.map((row) => row.name));
      if (
        [...requiredIndexes, ...requiredTriggers].some(
          (name) => !present.has(name),
        )
      )
        throw new Error("Required schema object missing");
    }
  } catch (cause) {
    throw new Error(
      "数据库现有结构与已记录版本不一致，升级已停止；请恢复缺失的表、列、索引或触发器。",
      { cause },
    );
  }
}

export async function inspectApplicationSchema(
  db: D1Executor,
  dialect: SqlDialect,
  baseline: readonly string[],
) {
  const migrations = applicationMigrations(baseline, dialect);
  const version = await currentVersion(db, dialect, migrations);
  const rows =
    dialect === "postgres"
      ? await db.query(
          "SELECT to_regclass('quietpress.posts') IS NOT NULL AS present",
        )
      : await db.query(
          "SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='posts'",
        );
  const schemaExists = Boolean(rows[0]?.present);
  await verifyAppliedStructure(db, dialect, baseline, version);
  return {
    state: !schemaExists
      ? "empty"
      : !version
        ? "untracked"
        : version < migrations.length
          ? "pending"
          : "current",
    schemaExists,
    currentVersion: version,
    latestVersion: migrations.length,
    applied: migrations
      .slice(0, version)
      .map(({ name }, index) => ({ version: index + 1, name })),
    pending: migrations
      .slice(version)
      .map(({ name }, index) => ({ version: version + index + 1, name })),
    historyValidation: "version-and-name",
    checksumValidation: "not-recorded",
    structureValidation: version ? "verified" : "not-checked",
  };
}

async function currentVersion(
  db: D1Executor,
  dialect: SqlDialect,
  migrations: Migration[],
) {
  const exists =
    dialect === "postgres"
      ? await db.query(
          "SELECT to_regclass('quietpress.quietpress_schema_migrations') AS name",
        )
      : await db.query(
          "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
          [ledger],
        );
  if (!exists[0]?.name) return 0;
  const history = await db.query(
    `SELECT version,name FROM ${ledger} ORDER BY version`,
  );
  for (const [index, row] of history.entries()) {
    if (Number(row.version) > migrations.length)
      throw new Error(
        "数据库已由更新版本的 QuietPress 升级，请使用匹配的应用版本。",
      );
    if (
      Number(row.version) !== index + 1 ||
      row.name !== migrations[index]?.name
    )
      throw new Error("数据库迁移账本不连续或包含未知记录，升级已停止。");
  }
  return history.length;
}

export async function migrateApplicationSchema(
  db: D1Executor,
  dialect: SqlDialect,
  baseline: readonly string[],
) {
  // Keep applied versions immutable. Put subsequent schema changes in a new entry.
  const migrations = applicationMigrations(baseline, dialect);
  let observed = await currentVersion(db, dialect, migrations);
  await verifyAppliedStructure(db, dialect, baseline, observed);
  while (observed < migrations.length) {
    const statements: D1Statement[] = [];
    if (dialect === "postgres") {
      statements.push({ sql: "SELECT pg_advisory_xact_lock(17680200)" });
      statements.push({
        sql: "DO $$ BEGIN IF to_regnamespace('quietpress') IS NULL THEN CREATE SCHEMA quietpress; END IF; END $$",
      });
    }
    statements.push({
      sql: `CREATE TABLE IF NOT EXISTS ${ledger} (version INTEGER PRIMARY KEY CHECK(version>0), name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)`,
    });
    for (let i = observed; i < migrations.length; i++) {
      // D1 has atomic batches, but no interactive transaction. Claim the next
      // version inside the batch before running DDL, rejecting a stale plan
      // under the same write lock. A failed statement rolls back the claim too.
      statements.push({
        sql: `INSERT INTO ${ledger}(version,name,applied_at) SELECT CASE WHEN coalesce(max(version),0) = ? THEN ? ELSE 0 END, ?, ? FROM ${ledger}`,
        params: [i, i + 1, migrations[i].name, new Date().toISOString()],
      });
      statements.push(...migrations[i].statements.map((sql) => ({ sql })));
    }
    try {
      await db.batch(statements);
      return;
    } catch (error) {
      // A parallel installer or a newer binary may have won the version claim.
      const actual = await currentVersion(db, dialect, migrations);
      if (actual <= observed) throw error;
      observed = actual;
    }
  }
}
