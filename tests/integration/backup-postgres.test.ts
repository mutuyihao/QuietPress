import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createPostgresDataClient,
  getPostgresExecutor,
  initializePostgresSchema,
} from "@/lib/db/postgres";
import { provisionSqlOwner } from "@/lib/auth/owner";
import type { DataClient } from "@/lib/db/data-client";
import type { BackupData } from "@/lib/backup/schema";

// This separate URL must name a disposable database: the suite deliberately
// empties content tables to exercise restores and concurrent empty-site checks.
const url = process.env.QUIETPRESS_TEST_BACKUP_POSTGRES_URL;
describe.skipIf(!url)("native PostgreSQL backup contract", () => {
  let db: ReturnType<typeof getPostgresExecutor>;
  let admin: DataClient;
  let owner: string;
  const post = randomUUID(),
    tag = randomUUID(),
    parent = randomUUID(),
    child = randomUUID();
  const clearContent = () =>
    db.batch([
      { sql: "DELETE FROM posts" },
      { sql: "DELETE FROM tags" },
      { sql: "DELETE FROM newsletter_subscribers" },
    ]);
  beforeAll(async () => {
    db = getPostgresExecutor(url!);
    await initializePostgresSchema(db);
    owner = await provisionSqlOwner(
      db,
      "backup@example.invalid",
      "backup-fixture-password",
    );
    admin = createPostgresDataClient(db, "admin", owner);
  });
  beforeEach(async () => {
    await clearContent();
    await db.batch([
      {
        sql: "UPDATE site_settings SET site_name='Original',base_url='https://target.example',storage_provider='local'",
      },
      {
        sql: "INSERT INTO posts(id,title,slug,content_markdown,author_id) VALUES(?,'Backup','backup','Body',?)",
        params: [post, owner],
      },
      {
        sql: "INSERT INTO tags(id,name,slug) VALUES(?,'Tag','tag')",
        params: [tag],
      },
      {
        sql: "INSERT INTO post_tags(post_id,tag_id) VALUES(?,?)",
        params: [post, tag],
      },
      {
        sql: "INSERT INTO comments(id,post_id,content) VALUES(?,?,'Parent')",
        params: [parent, post],
      },
      {
        sql: "INSERT INTO comments(id,post_id,parent_id,content) VALUES(?,?,?,'Child')",
        params: [child, post, parent],
      },
      {
        sql: "INSERT INTO post_revisions(id,post_id,title,content_markdown) VALUES(?,?,'Before','Old body')",
        params: [randomUUID(), post],
      },
      {
        sql: "INSERT INTO post_slug_redirects(id,post_id,slug) VALUES(?,?,'old')",
        params: [randomUUID(), post],
      },
      { sql: "INSERT INTO view_events(post_id) VALUES(?)", params: [post] },
    ]);
  });
  afterAll(async () => {
    await db?.close();
  });
  const snapshot = async () => {
    const result = await admin.rpc("quietpress_export_backup");
    expect(result.error).toBeNull();
    return result.data as BackupData;
  };
  const restore = (payload: BackupData) =>
    admin.rpc("quietpress_restore_backup", { payload, editor_id: owner });

  it("exports and restores post totals while explicitly omitting only event details", async () => {
    await db.query("UPDATE posts SET views_count=321 WHERE id=?", [post]);
    const result = await admin.rpc(
      "quietpress_export_backup_without_view_events",
    );
    expect(result.error).toBeNull();
    const data = result.data as BackupData;
    expect(data.view_events_omitted).toBe(true);
    expect(data.view_events).toEqual([]);
    expect(data.posts[0].views_count).toBe(321);
    expect((await snapshot()).view_events).toHaveLength(1);
    await clearContent();
    expect((await restore(data)).error).toBeNull();
    const restored = await snapshot();
    expect(restored.view_events).toEqual([]);
    expect(restored.posts[0].views_count).toBe(321);
  });

  it("round-trips all relational content and preserves target deployment settings", async () => {
    const data = await snapshot();
    expect(JSON.stringify(data)).not.toContain("password");
    await clearContent();
    data.settings.base_url = "https://old.example";
    expect((await restore(data)).error).toBeNull();
    expect(
      await db.query("SELECT id,parent_id FROM comments ORDER BY content"),
    ).toEqual([
      { id: child, parent_id: parent },
      { id: parent, parent_id: null },
    ]);
    expect(
      await db.query("SELECT base_url,storage_provider FROM site_settings"),
    ).toEqual([
      { base_url: "https://target.example", storage_provider: "local" },
    ]);
    const restored = await snapshot();
    expect(restored.posts).toEqual(data.posts);
    expect(restored.post_revisions).toEqual(data.post_revisions);
    expect(restored.view_events).toEqual(data.view_events);
  });

  it("rolls back settings, posts and tags when a later relationship insert fails", async () => {
    const data = await snapshot();
    await clearContent();
    data.settings.site_name = "Must roll back";
    data.post_tags.push({ ...data.post_tags[0] });
    expect((await restore(data)).error).toBeTruthy();
    expect(await db.query("SELECT id FROM posts")).toEqual([]);
    expect(await db.query("SELECT id FROM tags")).toEqual([]);
    expect(await db.query("SELECT site_name FROM site_settings")).toEqual([
      { site_name: "Original" },
    ]);
  });

  it("allows exactly one of two concurrent restores into the same empty target", async () => {
    const data = await snapshot();
    await clearContent();
    const results = await Promise.all([restore(data), restore(data)]);
    expect(results.filter((result) => !result.error)).toHaveLength(1);
    expect(results.filter((result) => result.error)).toHaveLength(1);
    expect(await db.query("SELECT id FROM posts")).toEqual([{ id: post }]);
    expect(await db.query("SELECT id FROM comments")).toHaveLength(2);
  });
});
