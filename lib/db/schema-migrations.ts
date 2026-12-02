import type { D1Executor, D1Statement } from "./d1/transport";
import type { SqlDialect } from "./d1/dialect";

const ledger = "quietpress_schema_migrations";
interface Migration {
  name: string;
  statements: readonly string[];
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
  const migrations: Migration[] = [
    { name: "core", statements: baseline },
    {
      name: "management_indexes",
      statements: [
        "CREATE INDEX IF NOT EXISTS posts_status_updated ON posts(status,updated_at DESC)",
        "CREATE INDEX IF NOT EXISTS mcp_audit_created ON mcp_oauth_audit_logs(created_at DESC)",
      ],
    },
  ];
  let observed = await currentVersion(db, dialect, migrations);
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
