import { createHash } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { expect } from "vitest";
import { authenticateSqlOwner, readOwnerSession } from "@/lib/auth/owner";
import { initializeD1Schema } from "@/lib/db/d1/schema";
import type { D1Executor, D1Statement } from "@/lib/db/d1/transport";
import legacy from "../fixtures/legacy-d5f2493.json";

export { legacy };

export function assertLegacyFixtureProvenance() {
  expect(legacy.sourceCommit).toBe("d5f249348c94a294e0279808e7f4d33c48235290");
  expect(legacy.schemaVersion).toBe(2);
  expect(
    createHash("sha256")
      .update(JSON.stringify(legacy.schemaStatements))
      .digest("hex"),
  ).toBe(legacy.schemaSha256);
  expect(
    createHash("sha256")
      .update(JSON.stringify(legacy.seedStatements))
      .digest("hex"),
  ).toBe(legacy.seedSha256);
  expect(legacy.sourceFiles.map((file) => file.path)).toEqual([
    "lib/db/d1/schema.ts",
    "lib/db/schema-migrations.ts",
    "lib/db/d1/dialect.ts",
    "lib/auth/owner.ts",
  ]);
  expect(
    legacy.schemaStatements.some((statement) =>
      statement.sql.includes("content_version"),
    ),
  ).toBe(false);
}

/** Fresh connection only: no current schema generator participates in the old fixture. */
export function openEmptySqlite() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys=ON");
  const run = ({ sql, params = [] }: D1Statement) =>
    sqlite.prepare(sql).all(...(params as SQLInputValue[]));
  const db: D1Executor = {
    query: async (sql, params = []) => run({ sql, params }),
    batch: async (statements) => {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const rows = statements.map(run);
        sqlite.exec("COMMIT");
        return rows;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { sqlite, db };
}

export async function applyLegacyFixture(db: D1Executor) {
  assertLegacyFixtureProvenance();
  await db.batch(legacy.schemaStatements);
  await db.batch(legacy.seedStatements);
}

export async function verifyLegacyUpgrade(db: D1Executor) {
  await applyLegacyFixture(db);
  const [oldVersion] = await db.query(
    "SELECT max(version) AS version FROM quietpress_schema_migrations",
  );
  expect(oldVersion.version).toBe(2);
  const ownerQuery =
    "SELECT id,email,password_hash,credential_version,created_at FROM d1_owner";
  const beforeOwner = await db.query(ownerQuery);
  const [beforePost] = await db.query("SELECT * FROM posts WHERE id=?", [
    legacy.ids.post,
  ]);
  expect(beforePost).toEqual(legacy.expectedPost);
  const beforeToken = await authenticateSqlOwner(
    db,
    legacy.credentials.email,
    legacy.credentials.password,
  );
  expect(beforeToken).toBeTruthy();
  expect(await readOwnerSession(db, beforeToken!)).toMatchObject({
    id: legacy.ownerId,
    email: legacy.credentials.email,
  });
  await initializeD1Schema(db);
  const [afterPost] = await db.query("SELECT * FROM posts WHERE id=?", [
    legacy.ids.post,
  ]);
  expect(
    Object.fromEntries(
      Object.keys(beforePost).map((key) => [key, afterPost[key]]),
    ),
  ).toEqual(beforePost);
  expect(afterPost.content_version).toMatch(/^[0-9a-f-]{36}$/);
  expect(await db.query(ownerQuery)).toEqual(beforeOwner);
  expect(await readOwnerSession(db, beforeToken!)).toMatchObject({
    id: legacy.ownerId,
  });
  const newToken = await authenticateSqlOwner(
    db,
    legacy.credentials.email,
    legacy.credentials.password,
  );
  expect(await readOwnerSession(db, newToken!)).toMatchObject({
    id: legacy.ownerId,
  });
  expect(
    await db.query("SELECT count(*) AS n FROM post_write_operations"),
  ).toEqual([{ n: 0 }]);
  expect(await db.query("SELECT count(*) AS n FROM import_operations")).toEqual(
    [{ n: 0 }],
  );
  const history = await db.query(
    "SELECT * FROM quietpress_schema_migrations ORDER BY version",
  );
  expect(history.length).toBeGreaterThanOrEqual(4);
  await initializeD1Schema(db);
  expect(
    await db.query(
      "SELECT * FROM quietpress_schema_migrations ORDER BY version",
    ),
  ).toEqual(history);
  expect(
    (
      await db.query("SELECT content_version FROM posts WHERE id=?", [
        legacy.ids.post,
      ])
    )[0].content_version,
  ).toBe(afterPost.content_version);
}
