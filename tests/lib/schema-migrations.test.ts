import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initializeD1Schema, nowSql } from "@/lib/db/d1/schema";
import { openTestD1 } from "../helpers/d1";

describe("application database schema history", () => {
  let fixture: Awaited<ReturnType<typeof openTestD1>>;
  beforeEach(async () => {
    fixture = await openTestD1();
  });
  afterEach(() => fixture.sqlite.close());
  async function removeVersionThree() {
    await fixture.db.query("DROP TABLE mcp_mutations");
    await fixture.db.query("DROP TABLE import_operations");
    await fixture.db.query(
      "DELETE FROM quietpress_schema_migrations WHERE version IN (4,5)",
    );
    for (const trigger of [
      "posts_initial_version",
      "posts_content_version",
      "post_tags_version_insert",
      "post_tags_version_update",
      "post_tags_version_delete",
    ])
      await fixture.db.query(`DROP TRIGGER ${trigger}`);
    await fixture.db.query("DROP TABLE post_write_operations");
    await fixture.db.query("ALTER TABLE posts DROP COLUMN content_version");
    await fixture.db.query(`CREATE TRIGGER posts_touch AFTER UPDATE ON posts
      WHEN NEW.updated_at=OLD.updated_at AND NEW.updated_at<>${nowSql} AND NEW.views_count=OLD.views_count
      BEGIN UPDATE posts SET updated_at=${nowSql} WHERE rowid=NEW.rowid; END`);
    await fixture.db.query(
      "DELETE FROM quietpress_schema_migrations WHERE version=3",
    );
  }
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

  it("upgrades v4 without changing content or the prior ledger, then detects a missing receipt table", async () => {
    const { db } = fixture;
    await db.query("DROP TABLE mcp_mutations");
    await db.query("DELETE FROM quietpress_schema_migrations WHERE version=5");
    await db.query(
      "INSERT INTO posts(id,title,slug,content_markdown) VALUES('p','Keep','keep','body')",
    );
    const ledger =
      "SELECT * FROM quietpress_schema_migrations WHERE version <= 4 ORDER BY version";
    const history = await db.query(ledger);
    const rows = await db.query("SELECT * FROM posts");
    await initializeD1Schema(db);
    await initializeD1Schema(db);
    expect(await db.query(ledger)).toEqual(history);
    expect(await db.query("SELECT * FROM posts")).toEqual(rows);
    expect(await db.query("SELECT * FROM mcp_mutations")).toEqual([]);
    await db.query("DROP TABLE mcp_mutations");
    await expect(initializeD1Schema(db)).rejects.toThrow();
  });

  it("adopts an unversioned site once even when initializers overlap", async () => {
    const db = fixture.db;
    await removeVersionThree();
    await db.query(
      "INSERT INTO posts(id,title,slug,content_markdown) VALUES('p','Existing','existing','body')",
    );
    await db.query("DROP TABLE quietpress_schema_migrations");
    await Promise.all([initializeD1Schema(db), initializeD1Schema(db)]);
    expect(await versions()).toEqual([
      { version: 1, name: "core" },
      { version: 2, name: "management_indexes" },
      { version: 3, name: "post_write_protocol" },
      { version: 4, name: "import_receipts" },
      { version: 5, name: "mcp_mutations" },
    ]);
    expect(await db.query("SELECT title FROM posts")).toEqual([
      { title: "Existing" },
    ]);
  });

  it("upgrades an older version and leaves the recorded changes intact on repeated starts", async () => {
    await removeVersionThree();
    await fixture.db.query(
      "INSERT INTO posts(id,title,slug,content_markdown,updated_at) VALUES('legacy','Legacy','legacy','Body','2020-01-01T00:00:00.000Z')",
    );
    await fixture.db.query("DROP INDEX posts_status_updated");
    await fixture.db.query(
      "DELETE FROM quietpress_schema_migrations WHERE version=2",
    );
    await initializeD1Schema(fixture.db);
    expect(await hasIndex()).toBe(true);
    const [post] = await fixture.db.query(
      "SELECT content_version,updated_at FROM posts WHERE id='legacy'",
    );
    expect(post.content_version).toMatch(/^[0-9a-f-]{36}$/);
    expect(post.updated_at).toBe("2020-01-01T00:00:00.000Z");
    const history = await fixture.db.query(
      "SELECT * FROM quietpress_schema_migrations ORDER BY version",
    );
    await initializeD1Schema(fixture.db);
    expect(
      await fixture.db.query(
        "SELECT * FROM quietpress_schema_migrations ORDER BY version",
      ),
    ).toEqual(history);
    expect(
      await fixture.db.query(
        "SELECT content_version,updated_at FROM posts WHERE id='legacy'",
      ),
    ).toEqual([post]);
  });

  it("stops before applying DDL on newer or inconsistent histories", async () => {
    await fixture.db.query("DROP INDEX posts_status_updated");
    await fixture.db.query(
      "INSERT INTO quietpress_schema_migrations VALUES(6,'future','2027-01-01')",
    );
    await expect(initializeD1Schema(fixture.db)).rejects.toThrow("更新版本");
    expect(await hasIndex()).toBe(false);
    await fixture.db.query(
      "DELETE FROM quietpress_schema_migrations WHERE version IN (1,6)",
    );
    await expect(initializeD1Schema(fixture.db)).rejects.toThrow("不连续");
  });

  it("rolls back both the version and earlier DDL when an upgrade fails", async () => {
    await removeVersionThree();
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
