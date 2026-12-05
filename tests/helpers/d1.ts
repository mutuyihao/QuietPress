import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { initializeD1Schema } from "@/lib/db/d1/schema";
import type { D1Executor, D1Statement } from "@/lib/db/d1/transport";

export async function openTestD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  function execute({ sql, params = [] }: D1Statement) {
    return sqlite.prepare(sql).all(...(params as SQLInputValue[]));
  }
  const db: D1Executor = {
    async query(sql, params) {
      return execute({ sql, params });
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map(execute);
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  await initializeD1Schema(db);
  return { db, sqlite };
}
