import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initializeD1Schema } from "@/lib/db/d1/schema";
import { openTestD1 } from "../helpers/d1";

describe("application database schema history", () => {
  let fixture: Awaited<ReturnType<typeof openTestD1>>;
  beforeEach(async () => {
    fixture = await openTestD1();
  });
  afterEach(() => fixture.sqlite.close());
  const versions = () =>
    fixture.db.query(
      "SELECT version,name FROM quietpress_schema_migrations ORDER BY version",
    );
  const hasIndex = async () =>
    Boolean(
      (
        await fixture.db.query(
          "SELECT 1 FROM sqlite_master WHERE name='posts_status_updated'",
        )
      )[0],
    );

  it("adopts an unversioned site once even when initializers overlap", async () => {
    const db = fixture.db;
    await db.query(
      "INSERT INTO posts(id,title,slug,content_markdown) VALUES('p','Existing','existing','body')",
    );
    await db.query("DROP TABLE quietpress_schema_migrations");
    await Promise.all([initializeD1Schema(db), initializeD1Schema(db)]);
    expect(await versions()).toEqual([
      { version: 1, name: "core" },
      { version: 2, name: "management_indexes" },
    ]);
    expect(await db.query("SELECT title FROM posts")).toEqual([
      { title: "Existing" },
    ]);
  });

  it("upgrades an older version and leaves the recorded changes intact on repeated starts", async () => {
    await fixture.db.query("DROP INDEX posts_status_updated");
    await fixture.db.query(
      "DELETE FROM quietpress_schema_migrations WHERE version=2",
    );
    await initializeD1Schema(fixture.db);
    expect(await hasIndex()).toBe(true);
    const history = await fixture.db.query(
      "SELECT * FROM quietpress_schema_migrations ORDER BY version",
    );
    await initializeD1Schema(fixture.db);
    expect(
      await fixture.db.query(
        "SELECT * FROM quietpress_schema_migrations ORDER BY version",
      ),
    ).toEqual(history);
  });

  it("stops before applying DDL on newer or inconsistent histories", async () => {
    await fixture.db.query("DROP INDEX posts_status_updated");
    await fixture.db.query(
      "INSERT INTO quietpress_schema_migrations VALUES(3,'future','2027-01-01')",
    );
    await expect(initializeD1Schema(fixture.db)).rejects.toThrow("更新版本");
    expect(await hasIndex()).toBe(false);
    await fixture.db.query(
      "DELETE FROM quietpress_schema_migrations WHERE version IN (1,3)",
    );
    await expect(initializeD1Schema(fixture.db)).rejects.toThrow("不连续");
  });

  it("rolls back both the version and earlier DDL when an upgrade fails", async () => {
    await fixture.db.query(
      "DELETE FROM quietpress_schema_migrations WHERE version=2",
    );
    await fixture.db.query("DROP INDEX posts_status_updated");
    await fixture.db.query("DROP TABLE mcp_oauth_audit_logs");
    await expect(initializeD1Schema(fixture.db)).rejects.toThrow();
    expect(await hasIndex()).toBe(false);
    expect(await versions()).toEqual([{ version: 1, name: "core" }]);
  });

  it("requires existing tables to match the baseline before recording it", async () => {
    await fixture.db.query("DROP TABLE quietpress_schema_migrations");
    await fixture.db.query(
      "ALTER TABLE post_revisions RENAME COLUMN excerpt TO legacy_excerpt",
    );
    await expect(initializeD1Schema(fixture.db)).rejects.toThrow();
    expect(
      await fixture.db.query(
        "SELECT name FROM sqlite_master WHERE name='quietpress_schema_migrations'",
      ),
    ).toEqual([]);
  });
});
