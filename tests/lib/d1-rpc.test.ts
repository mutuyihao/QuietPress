import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeD1Rpc } from "@/lib/db/d1/rpc";
import { openTestD1 } from "../helpers/d1";
import type { D1Executor } from "@/lib/db/d1/transport";

describe("D1 application operations", () => {
  const owner = "owner";
  let sqlite: DatabaseSync;
  let db: D1Executor;
  const run = (name: string, args: Record<string, unknown> = {}) =>
    executeD1Rpc(db, "admin", owner, name, args);
  const save = (
    id: string,
    fields: Record<string, unknown>,
    isNew = true,
    tagIds: string[] | null = null,
  ) =>
    run("quietpress_save_post", {
      post_id: id,
      editor_id: owner,
      is_new: isNew,
      tag_ids: tagIds,
      post_fields: fields,
    });
  beforeEach(async () => {
    ({ sqlite, db } = await openTestD1());
    await db.query(
      "INSERT INTO d1_owner (singleton,id,email,password_hash,created_at) VALUES (1,?,'owner@example.test','hash','2026-01-01')",
      [owner],
    );
  });
  afterEach(() => sqlite.close());

  it("saves post/labels/redirects/revisions atomically and timestamps a manual publication once", async () => {
    await db.query(
      "INSERT INTO tags (id,name,slug) VALUES ('t','Label','label')",
    );
    await save(
      "p",
      { title: "First", slug: "first", content_markdown: "Body" },
      true,
      ["t"],
    );
    await expect(
      save("p", { slug: "changed", title: "Lost" }, false, ["missing"]),
    ).rejects.toThrow();
    expect(await db.query("SELECT slug,title FROM posts")).toEqual([
      { slug: "first", title: "First" },
    ]);
    expect(await db.query("SELECT post_id,tag_id FROM post_tags")).toEqual([
      { post_id: "p", tag_id: "t" },
    ]);
    expect(await db.query("SELECT id FROM post_slug_redirects")).toEqual([]);
    await save("p", { slug: "renamed", excerpt: "summary" }, false);
    expect(await db.query("SELECT slug FROM post_slug_redirects")).toEqual([
      { slug: "first" },
    ]);
    expect(await db.query("SELECT count(*) AS n FROM post_revisions")).toEqual([
      { n: 2 },
    ]);
    const opts = { post_ids: ["p"], next_status: "published" };
    await run("quietpress_update_post_status", opts);
    const [published] = await db.query("SELECT published_at FROM posts");
    expect(published.published_at).toBeTruthy();
    await run("quietpress_update_post_status", opts);
    expect(await db.query("SELECT published_at FROM posts")).toEqual([
      published,
    ]);
  });

  it("searches published articles literally, returns only visible comment fields, and counts events", async () => {
    const fields = {
      slug: "visible",
      title: "a_中文%",
      content_markdown: "body",
      status: "published",
    };
    await save("p", fields);
    await save("d", { ...fields, slug: "draft", status: "draft" });
    const pub = (name: string, args: Record<string, unknown>) =>
      executeD1Rpc(db, "public", undefined, name, args);
    expect(await pub("search_posts", { search_query: "_中文%" })).toMatchObject(
      [{ id: "p" }],
    );
    expect(await pub("increment_post_views", { post_id: "d" })).toBe(false);
    expect(await pub("increment_post_views", { post_id: "p" })).toBe(true);
    await db.query(
      "INSERT INTO comments(id,post_id,content,status,author_email,ip_hash) VALUES ('one','p','public','approved','private@example.test','private'),('two','p','hidden','pending',NULL,NULL)",
    );
    await db.query(
      "INSERT INTO comments(id,post_id,parent_id,content,status) VALUES ('three','p','one','reply','approved')",
    );
    const tree = await pub("get_public_comment_tree", { target_post_id: "p" });
    expect(tree).toMatchObject([{ id: "one", children: [{ id: "three" }] }]);
    expect(JSON.stringify(tree)).not.toMatch(
      /private|hidden|author_email|ip_hash/,
    );
    await db.query(
      "INSERT INTO view_events(post_id,viewed_at) VALUES ('p','2026-01-01T09:00:00.000Z')",
    );
    expect(
      await run("get_daily_views", {
        start_date: "2026-01-01",
        end_date: "2026-01-01",
      }),
    ).toEqual([{ view_date: "2026-01-01", view_count: 1 }]);
    expect(
      await run("get_top_posts_daily", {
        start_date: "2026-01-01",
        end_date: "2026-01-01",
      }),
    ).toMatchObject([{ post_id: "p", view_count: 1 }]);
    expect(await run("get_admin_post_summary")).toMatchObject({
      totalPosts: 2,
      totalViews: 1,
      draftsCount: 1,
    });
    await expect(pub("get_admin_post_summary", {})).rejects.toThrow(
      "Unauthorized",
    );
    const args = { rate_key: "x", window_seconds: 60, max_requests: 1 };
    await expect(run("check_rate_limit", args)).rejects.toThrow();
    const rate = () =>
      executeD1Rpc(db, "service", undefined, "check_rate_limit", args);
    expect(await rate()).toMatchObject([{ allowed: true }]);
    expect(await rate()).toMatchObject([{ allowed: false }]);
  });

  it("imports, skips, overwrites and duplicates inside one transaction", async () => {
    const payload = {
      meta: {
        app: "quietpress",
        version: 1,
        exported_at: "2026-01-01T00:00:00Z",
        source_url: null,
        counts: { posts: 1, tags: 1, media: 0 },
      },
      settings: null,
      tags: [{ slug: "one", name: "One", created_at: null }],
      posts: [
        {
          title: "Title",
          slug: "test",
          excerpt: null,
          content_markdown: "Body",
          cover_image_url: null,
          status: "draft",
          seo_title: null,
          seo_description: null,
          canonical_url: null,
          noindex: false,
          reading_time_minutes: 1,
          views_count: 5,
          published_at: null,
          created_at: null,
          updated_at: null,
          tag_slugs: ["one"],
        },
      ],
      media: [],
    };
    const migration = (action: string) =>
      run("import_quietpress_export_v1", {
        payload,
        choices: {
          postConflicts: { test: action },
          tagConflicts: { one: "overwrite" },
        },
      });
    expect(await migration("skip")).toMatchObject({
      posts_created: 1,
      tags_created: 1,
    });
    expect(await migration("skip")).toMatchObject({
      posts_skipped: 1,
      tags_reused: 1,
    });
    payload.posts[0].title = "New title";
    payload.tags[0].name = "Renamed";
    expect(await migration("overwrite")).toMatchObject({
      posts_overwritten: 1,
      tags_updated: 1,
    });
    expect(await migration("duplicate")).toMatchObject({ posts_duplicated: 1 });
    expect(await migration("duplicate")).toMatchObject({ posts_duplicated: 1 });
    expect(await db.query("SELECT slug FROM posts ORDER BY slug")).toEqual([
      { slug: "test" },
      { slug: "test-imported" },
      { slug: "test-imported-2" },
    ]);
    expect(await db.query("SELECT count(*) AS n FROM post_tags")).toEqual([
      { n: 3 },
    ]);
  });
});
