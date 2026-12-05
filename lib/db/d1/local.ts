import { mkdirSync, openSync, closeSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { installationDirectory } from "@/lib/install/config";
import type { D1Executor, D1Statement } from "./transport";

let connection: { path: string; db: DatabaseSync } | undefined;

// D1 and local SQLite share SQL semantics. Keep an entire batch on this synchronous
// connection, so no other request can interleave its writes within the transaction.
export function localExecutor(): D1Executor {
  const directory = installationDirectory();
  mkdirSync(/* turbopackIgnore: true */ directory, {
    mode: 0o700,
    recursive: true,
  });
  const path = join(/* turbopackIgnore: true */ directory, "quietpress.sqlite");
  if (connection?.path !== path) {
    closeSync(openSync(/* turbopackIgnore: true */ path, "a", 0o600));
    connection?.db.close();
    const sqlite = process.getBuiltinModule(
      "node:sqlite",
    ) as typeof import("node:sqlite");
    const db = new sqlite.DatabaseSync(path);
    db.exec(
      "PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;",
    );
    connection = { path, db };
  }
  const { db } = connection;
  function run({ sql, params = [] }: D1Statement) {
    return db.prepare(sql).all(...(params as SQLInputValue[]));
  }
  return {
    async query(sql, params) {
      return run({ sql, params });
    },
    async batch(statements) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const rows = statements.map(run);
        db.exec("COMMIT");
        return rows;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
