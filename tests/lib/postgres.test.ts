import { verifyMcpMutationContract } from "../helpers/mcp-mutation-contract";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getPostgresExecutor,
  initializePostgresSchema,
  createPostgresDataClient,
} from "@/lib/db/postgres";
import {
  provisionSqlOwner,
  authenticateSqlOwner,
  readOwnerSession,
  changeOwnerPassword,
  revokeOwnerSession,
} from "@/lib/auth/owner";
import { createRepositories } from "@/lib/db";
import type { DataClient } from "@/lib/db/data-client";
import { logAdminAction } from "@/lib/audit-log";
import { verifyPostWriteContract } from "../helpers/post-write-contract";
import { verifyImportReceiptContract } from "../helpers/import-receipt-contract";
import { verifyPublicReadContract } from "../helpers/public-read-contract";

const url = process.env.QUIETPRESS_TEST_POSTGRES_URL;
// Only an explicitly provided isolated integration database participates.
describe.skipIf(!url)("native PostgreSQL contract", () => {
  const prefix = randomUUID().slice(0, 8);
  const email = "integration@example.invalid";
  const password = "integration-test-password";
  let db: ReturnType<typeof getPostgresExecutor>;
  let admin: DataClient;
  let reader: DataClient;
  let owner: string;
  beforeAll(async () => {
    db = getPostgresExecutor(url!);
    await initializePostgresSchema(db);
    await initializePostgresSchema(db);
    owner = await provisionSqlOwner(db, email, password);
    admin = createPostgresDataClient(db, "admin", owner);
    reader = createPostgresDataClient(db, "public");
  });
  afterAll(async () => {
    await db?.close();
  });

  it("uses the application schema and rotates owner sessions", async () => {
    expect(await db.query("SELECT current_schema AS schema")).toMatchObject([
      { schema: "quietpress" },
    ]);
    expect(
      await db.query(
        "SELECT rolsuper,rolcreaterole FROM pg_roles WHERE rolname = current_user",
      ),
    ).toEqual([{ rolsuper: false, rolcreaterole: false }]);
    const token = await authenticateSqlOwner(db, email, password);
    expect(await readOwnerSession(db, token!)).toMatchObject({ id: owner });
    const rotated = await changeOwnerPassword(
      db,
      token!,
      password,
      password + "-rotated",
    );
    expect(rotated).toBeTruthy();
    expect(await readOwnerSession(db, token!)).toBeNull();
    const restored = await changeOwnerPassword(
      db,
      rotated!,
      password + "-rotated",
      password,
    );
    await revokeOwnerSession(db, restored!);
    expect(await readOwnerSession(db, restored!)).toBeNull();
  });

  it("saves, queries and moderates through ordinary repositories with transactional rollback", async () => {
    const id = randomUUID(),
      tagId = randomUUID(),
      slug = "first-" + prefix;
    expect(
      (
        await admin
          .from("tags")
          .insert({ id: tagId, name: prefix, slug: prefix })
      ).error,
    ).toBeNull();
    const args = {
      post_id: id,
      editor_id: owner,
      tag_ids: [tagId],
      is_new: true,
      post_fields: {
        title: "PG_" + prefix,
        slug,
        content_markdown: "Body",
        status: "published",
      },
    };
    expect(await admin.rpc("quietpress_save_post", args)).toMatchObject({
      data: id,
      error: null,
    });
    const repos = createRepositories(reader);
    expect(await repos.posts.getBySlug(slug)).toMatchObject({
      id,
      tags: [{ id: tagId }],
    });
    expect((await repos.posts.listByTag(prefix)).items[0]).toMatchObject({
      id,
    });
    expect(
      (await repos.posts.list(1, 10)).items.some((row) => row.id === id),
    ).toBe(true);
    expect(
      await reader.rpc("search_posts", {
        search_query: args.post_fields.title.toLowerCase(),
      }),
    ).toMatchObject({ data: [{ id }] });
    expect(
      (
        await admin.rpc("quietpress_save_post", {
          ...args,
          is_new: false,
          tag_ids: [randomUUID()],
          post_fields: { slug: "failed-" + prefix },
        })
      ).error,
    ).toBeTruthy();
    expect(await repos.posts.getBySlug(slug)).toMatchObject({
      id,
      slug,
      tags: [{ id: tagId }],
    });
    expect(
      (
        await reader.from("comments").insert({
          post_id: id,
          content: "First",
          status: "pending",
          author_email: "hidden@example.invalid",
        })
      ).error,
    ).toBeNull();
    expect(
      (await reader.rpc("get_public_comment_tree", { target_post_id: id }))
        .data,
    ).toEqual([]);
    expect(
      (
        await admin
          .from("comments")
          .update({ status: "approved" })
          .eq("post_id", id)
      ).error,
    ).toBeNull();
    expect(
      (await reader.rpc("get_public_comment_tree", { target_post_id: id }))
        .data,
    ).toMatchObject([{ content: "First" }]);
    expect(
      (await reader.from("comments").select("author_email")).error,
    ).toBeTruthy();
    await logAdminAction(admin, {
      action: "integration",
      entityType: "post",
      entityId: id,
      userId: owner,
      metadata: { source: "test" },
    });
    expect(
      (
        await admin
          .from("admin_audit_logs")
          .select("metadata")
          .eq("entity_id", id)
          .single()
      ).data,
    ).toMatchObject({ metadata: { source: "test" } });
    expect(
      await reader.rpc("increment_post_views", { post_id: id }),
    ).toMatchObject({ data: true });
    expect(
      (await reader.from("view_events").insert({ post_id: id })).error,
    ).toBeNull();
    const today = new Date().toISOString().slice(0, 10);
    const dateRange = { start_date: today, end_date: today };
    expect((await admin.rpc("get_daily_views", dateRange)).data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          view_date: today,
          count: expect.any(Number),
        }),
      ]),
    );
    expect((await admin.rpc("get_top_posts_daily", dateRange)).data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ post_id: id, view_count: 1 }),
      ]),
    );
    expect((await admin.rpc("get_admin_post_summary")).data).toMatchObject({
      totalTags: expect.any(Number),
      totalPosts: expect.any(Number),
    });
    const service = createPostgresDataClient(db, "service");
    const limit = { rate_key: prefix, window_seconds: 60, max_requests: 1 };
    expect((await service.rpc("check_rate_limit", limit)).data).toMatchObject([
      { allowed: true },
    ]);
    expect((await service.rpc("check_rate_limit", limit)).data).toMatchObject([
      { allowed: false },
    ]);
    expect(
      (
        await admin.rpc("quietpress_update_post_status", {
          post_ids: [id],
          next_status: "archived",
        })
      ).error,
    ).toBeNull();
    expect(await repos.posts.getBySlug(slug)).toBeNull();
    expect((await admin.from("posts").delete().eq("id", id)).error).toBeNull();
  });

  it("returns only actual rows on a bulk visibility change or deletion", async () => {
    const id = randomUUID(),
      slug = "batch-" + prefix;
    expect(
      (
        await admin.from("posts").insert({
          id,
          slug,
          title: "Batch",
          content_markdown: "Body",
          status: "draft",
        })
      ).error,
    ).toBeNull();
    const posts = createRepositories(admin).posts;
    expect(
      await posts.updateStatus([id, id, randomUUID()], "published"),
    ).toEqual([{ id, slug }]);
    expect(await posts.updateStatus([id], "published")).toEqual([]);
    expect(await posts.deleteBatch([id, randomUUID()])).toEqual([{ id, slug }]);
    expect(await posts.deleteBatch([id])).toEqual([]);
  });

  it("enforces the shared optimistic write and durable retry contract", async () => {
    await verifyPostWriteContract(db, owner, "postgres");
  });
  it("commits confirmed MCP operations once under concurrent retries", async () => {
    await verifyMcpMutationContract(db, owner, "postgres");
  });
  it("persists import counts and media with the transaction under concurrent retries", async () => {
    await verifyImportReceiptContract(db, owner, "postgres");
  });
  it("ranks all related candidates and counts and paginates public tag relations", async () => {
    await verifyPublicReadContract(db, reader);
  });

  it("imports v1 content atomically and handles a duplicate", async () => {
    const slug = "import-" + prefix;
    const imported = {
      title: "Import",
      slug,
      excerpt: null,
      content_markdown: "Body",
      cover_image_url: null,
      status: "draft",
      seo_title: null,
      seo_description: null,
      canonical_url: null,
      noindex: false,
      reading_time_minutes: 1,
      views_count: 0,
      published_at: null,
      created_at: null,
      updated_at: null,
      tag_slugs: [slug],
    };
    const payload = {
      meta: {
        app: "quietpress",
        version: 1,
        exported_at: new Date().toISOString(),
        source_url: null,
        counts: { posts: 1, tags: 1, media: 0 },
      },
      settings: null,
      tags: [{ slug, name: "Import", created_at: null }],
      posts: [imported],
      media: [],
    };
    const opts = {
      payload,
      choices: { postConflicts: { [slug]: "duplicate" } },
    };
    expect(await admin.rpc("import_quietpress_export_v1", opts)).toMatchObject({
      data: { posts_created: 1, tags_created: 1 },
      error: null,
    });
    expect(await admin.rpc("import_quietpress_export_v1", opts)).toMatchObject({
      data: { posts_duplicated: 1, tags_reused: 1 },
      error: null,
    });
  });
});
