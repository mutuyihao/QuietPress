import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestD1 } from "../helpers/d1";
import { verifyPostWriteContract } from "../helpers/post-write-contract";
import { exportSqlBackup, restoreSqlBackup } from "@/lib/db/d1/backup";

describe("post write protocol on SQLite", () => {
  let fixture: Awaited<ReturnType<typeof openTestD1>>;
  const owner = randomUUID();
  beforeEach(async () => {
    fixture = await openTestD1();
    await fixture.db.query(
      "INSERT INTO d1_owner(singleton,id,email,password_hash,created_at) VALUES(1,?,'write@example.test','hash','2026-01-01')",
      [owner],
    );
  });
  afterEach(() => fixture.sqlite.close());
  it("enforces optimistic writes, durable retries and atomic rollback", async () => {
    await verifyPostWriteContract(fixture.db, owner, "sqlite");
  });
  it("keeps legacy portable backups independent of write versions and receipts", async () => {
    const id = randomUUID(),
      tag = randomUUID();
    await fixture.db.query(
      "INSERT INTO posts(id,title,slug,content_markdown,updated_at) VALUES(?,'Backup','backup','Body','2026-01-01T00:00:00.000Z')",
      [id],
    );
    await fixture.db.query(
      "INSERT INTO tags(id,name,slug) VALUES(?,'Backup','backup')",
      [tag],
    );
    await fixture.db.query(
      "INSERT INTO post_tags(post_id,tag_id) VALUES(?,?)",
      [id, tag],
    );
    const original = (
      await fixture.db.query("SELECT content_version FROM posts WHERE id=?", [
        id,
      ])
    )[0].content_version;
    const backup = await exportSqlBackup(fixture.db, "sqlite");
    expect(backup.posts[0]).not.toHaveProperty("content_version");
    expect(backup).not.toHaveProperty("post_write_operations");
    await fixture.db.query("DELETE FROM posts");
    await fixture.db.query("DELETE FROM tags");
    await restoreSqlBackup(fixture.db, backup, owner, "sqlite");
    expect(await exportSqlBackup(fixture.db, "sqlite")).toEqual(backup);
    expect(
      (
        await fixture.db.query("SELECT content_version FROM posts WHERE id=?", [
          id,
        ])
      )[0].content_version,
    ).not.toBe(original);
  });
});
