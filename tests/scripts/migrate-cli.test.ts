import { spawnSync } from "node:child_process";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import legacy from "../fixtures/legacy-d5f2493.json";

const root = resolve(".");
const runner = join(root, ".quietpress-tools/migrate.cjs");
let cwd: string;
let dataDirectory: string;
let databasePath: string;
function command(args: string[], extra: Record<string, string> = {}) {
  return spawnSync(process.execPath, [runner, ...args], {
    cwd,
    env: { NODE_ENV: "test", QUIETPRESS_DATA_DIR: dataDirectory, ...extra },
    encoding: "utf8",
    timeout: 30_000,
  });
}
function seedLegacy() {
  mkdirSync(dataDirectory, { recursive: true });
  writeFileSync(
    join(dataDirectory, "installation.json"),
    JSON.stringify({ provider: "sqlite", ipHashSecret: "isolated-fixture" }),
  );
  const db = new DatabaseSync(databasePath);
  db.exec("PRAGMA foreign_keys=ON; BEGIN");
  try {
    for (const statement of [
      ...legacy.schemaStatements,
      ...legacy.seedStatements,
    ])
      db.prepare(statement.sql).all(
        ...(("params" in statement ? statement.params : []) as SQLInputValue[]),
      );
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}
function readRows(sql: string) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

describe("migration runner targets and read-only checks", () => {
  beforeAll(() => {
    // Bundling executes no migration entry point and never reads installation data.
    const bundled = spawnSync(
      process.execPath,
      [join(root, "scripts/db-cli.mjs"), "--build-only"],
      { cwd: root, env: { NODE_ENV: "test" }, encoding: "utf8" },
    );
    expect(bundled.status, bundled.stderr).toBe(0);
  });
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "quietpress-migrate-cli-"));
    dataDirectory = join(cwd, "configured-data");
    databasePath = join(dataDirectory, "quietpress.sqlite");
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  it("does not invent a target or create a database during status/check/default upgrade", () => {
    expect(command([]).status).toBe(1);
    const status = command(["sqlite", "--status"]);
    expect(status.status, status.stderr).toBe(0);
    expect(JSON.parse(status.stdout)).toMatchObject({
      state: "missing",
      databasePath,
    });
    expect(command(["--check", "sqlite"]).status).toBe(2);
    expect(command(["sqlite"]).status).toBe(1);
    expect(existsSync(dataDirectory)).toBe(false);
  });

  it("reads an installed absolute SQLite target without changing its bytes or creating another site", () => {
    seedLegacy();
    mkdirSync(join(cwd, ".quietpress"));
    writeFileSync(
      join(cwd, ".quietpress/quietpress.sqlite"),
      "unrelated sentinel",
    );
    const original = readFileSync(databasePath);
    const files = readdirSync(dataDirectory);
    const status = command(["--status"]);
    expect(status.status, status.stderr).toBe(0);
    expect(JSON.parse(status.stdout)).toMatchObject({
      state: "pending",
      currentVersion: 2,
      latestVersion: 4,
      checksumValidation: "not-recorded",
      structureValidation: "verified",
      databasePath,
    });
    expect(command(["--check"]).status).toBe(2);
    expect(readFileSync(databasePath)).toEqual(original);
    expect(readdirSync(dataDirectory)).toEqual(files);
    expect(
      readFileSync(join(cwd, ".quietpress/quietpress.sqlite"), "utf8"),
    ).toBe("unrelated sentinel");
  });

  it("upgrades the stored target, retains original fields and reports an idempotent current state", () => {
    seedLegacy();
    const originalPosts = readRows("SELECT * FROM posts ORDER BY id");
    const originalOwner = readRows("SELECT * FROM d1_owner");
    const originalSessions = readRows(
      "SELECT * FROM d1_sessions ORDER BY token_hash",
    );
    const upgrade = command([]);
    expect(upgrade.status, upgrade.stderr).toBe(0);
    expect(JSON.parse(upgrade.stdout)).toMatchObject({
      state: "current",
      currentVersion: 4,
    });
    const posts = readRows("SELECT * FROM posts ORDER BY id");
    expect(
      posts.map((post, index) =>
        Object.fromEntries(
          Object.keys(originalPosts[index]).map((key) => [key, post[key]]),
        ),
      ),
    ).toEqual(originalPosts);
    expect(readRows("SELECT * FROM d1_owner")).toEqual(originalOwner);
    expect(readRows("SELECT * FROM d1_sessions ORDER BY token_hash")).toEqual(
      originalSessions,
    );
    const history = readRows(
      "SELECT * FROM quietpress_schema_migrations ORDER BY version",
    );
    expect(command(["--check"]).status).toBe(0);
    expect(command(["sqlite"]).status).toBe(0);
    expect(
      readRows("SELECT * FROM quietpress_schema_migrations ORDER BY version"),
    ).toEqual(history);
    expect(readRows("SELECT * FROM posts ORDER BY id")).toEqual(posts);
  });

  it("rolls back a real mid-migration DDL failure and permits retry after the conflict is repaired", () => {
    seedLegacy();
    let db = new DatabaseSync(databasePath);
    db.exec("CREATE TABLE post_write_operations(conflicting_object TEXT)");
    db.close();
    expect(command([]).status).toBe(1);
    expect(
      readRows(
        "SELECT max(version) AS version FROM quietpress_schema_migrations",
      ),
    ).toEqual([{ version: 2 }]);
    expect(
      readRows("PRAGMA table_info(posts)").some(
        (column) => column.name === "content_version",
      ),
    ).toBe(false);
    db = new DatabaseSync(databasePath);
    db.exec("DROP TABLE post_write_operations");
    db.close();
    expect(command([]).status).toBe(0);
    expect(command(["--check"]).status).toBe(0);
  });

  it("blocks structural drift and mismatched targets before any upgrade writes", () => {
    seedLegacy();
    const db = new DatabaseSync(databasePath);
    db.exec(
      "ALTER TABLE post_revisions RENAME COLUMN excerpt TO legacy_excerpt",
    );
    db.close();
    const bytes = readFileSync(databasePath);
    const status = command(["--status"]);
    expect(status.status).toBe(1);
    expect(status.stderr).toContain("结构与已记录版本不一致");
    expect(command([]).status).toBe(1);
    const mismatch = command(["postgres", "--status"], {
      QUIETPRESS_DATABASE_URL:
        "postgres://private:password@example.invalid/site",
    });
    expect(mismatch.status).toBe(1);
    expect(mismatch.stderr).not.toContain("password");
    expect(readFileSync(databasePath)).toEqual(bytes);
  });

  it("requires explicit initialization for an empty schema and never provisions an owner", () => {
    const initialized = command(["sqlite", "--initialize"]);
    expect(initialized.status, initialized.stderr).toBe(0);
    expect(JSON.parse(initialized.stdout).state).toBe("current");
    expect(readRows("SELECT count(*) AS count FROM d1_owner")).toEqual([
      { count: 0 },
    ]);
    expect(existsSync(join(dataDirectory, "installation.json"))).toBe(false);
    expect(command(["sqlite", "--status", "--check"]).status).toBe(1);
  });
});
