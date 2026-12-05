import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeD1Rpc } from "@/lib/db/d1/rpc";
import { openTestD1 } from "../helpers/d1";

describe("portable content backup database contract", () => {
  let source: Awaited<ReturnType<typeof openTestD1>>;
  let target: Awaited<ReturnType<typeof openTestD1>>;
  const owner = randomUUID();
  const post = randomUUID();
  const parent = randomUUID();
  beforeEach(async () => {
    source = await openTestD1();
    target = await openTestD1();
    for (const { db } of [source, target]) {
      await db.query(
        "INSERT INTO d1_owner(singleton,id,email,password_hash,created_at) VALUES(1,?,'owner@example.test','secret-not-for-export','2026-01-01')",
        [owner],
      );
    }
    await target.db.query(
      "UPDATE site_settings SET base_url='https://new.example',storage_provider='local'",
    );
    await source.db.query(
      "INSERT INTO posts(id,title,slug,content_markdown,author_id) VALUES(?,'Title','current','Body',?)",
      [post, owner],
    );
    await source.db.query(
      "INSERT INTO comments(id,post_id,content,author_email) VALUES(?,?,'Parent','reader@example.test')",
      [parent, post],
    );
    await source.db.query(
      "INSERT INTO comments(id,post_id,parent_id,content) VALUES(?,?,?,'Reply')",
      [randomUUID(), post, parent],
    );
    await source.db.query(
      "INSERT INTO post_revisions(id,post_id,title,content_markdown) VALUES(?,?,'Old title','Old body')",
      [randomUUID(), post],
    );
    await source.db.query(
      "INSERT INTO post_slug_redirects(id,post_id,slug) VALUES(?,?,'old-url')",
      [randomUUID(), post],
    );
  });
  afterEach(() => {
    source.sqlite.close();
    target.sqlite.close();
  });
  const snapshot = () =>
    executeD1Rpc(source.db, "admin", owner, "quietpress_export_backup", {});
  const restore = (payload: unknown) =>
    executeD1Rpc(target.db, "admin", owner, "quietpress_restore_backup", {
      payload,
      editor_id: owner,
    });

  it("restores comments, reply relationships, revisions and old URLs while preserving target configuration", async () => {
    const data = await snapshot();
    expect(JSON.stringify(data)).not.toContain("secret-not-for-export");
    await restore(data);
    expect(
      await target.db.query(
        "SELECT content,parent_id FROM comments ORDER BY content",
      ),
    ).toEqual([
      { content: "Parent", parent_id: null },
      { content: "Reply", parent_id: parent },
    ]);
    expect(
      await target.db.query("SELECT content_markdown FROM post_revisions"),
    ).toEqual([{ content_markdown: "Old body" }]);
    expect(
      await target.db.query("SELECT slug FROM post_slug_redirects"),
    ).toEqual([{ slug: "old-url" }]);
    expect(
      await target.db.query(
        "SELECT base_url,storage_provider FROM site_settings",
      ),
    ).toEqual([{ base_url: "https://new.example", storage_provider: "local" }]);
  });
  it("refuses a nonempty target without overwriting or partially importing", async () => {
    const data = await snapshot();
    await target.db.query(
      "INSERT INTO posts(id,title,slug,content_markdown) VALUES(?,'Keep','keep','Keep')",
      [randomUUID()],
    );
    await expect(restore(data)).rejects.toThrow();
    expect(await target.db.query("SELECT slug FROM posts")).toEqual([
      { slug: "keep" },
    ]);
    expect(await target.db.query("SELECT id FROM comments")).toEqual([]);
  });
  it("does not allow public callers to export private comments or restore content", async () => {
    await expect(
      executeD1Rpc(
        source.db,
        "public",
        undefined,
        "quietpress_export_backup",
        {},
      ),
    ).rejects.toThrow("Unauthorized");
    await expect(
      executeD1Rpc(
        target.db,
        "public",
        undefined,
        "quietpress_restore_backup",
        { payload: {} },
      ),
    ).rejects.toThrow("Unauthorized");
  });
});
