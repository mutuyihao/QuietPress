import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DataClient } from "@/lib/db/data-client";
import { createRepositories } from "@/lib/db";
import { createD1DataClient, initializeD1Schema } from "@/lib/db/d1";
import { openTestD1 } from "../helpers/d1";

describe("D1 content data access", () => {
  let fixture: Awaited<ReturnType<typeof openTestD1>>;
  let member: DataClient;
  let publicDb: DataClient;

  beforeEach(async () => {
    fixture = await openTestD1();
    member = createD1DataClient(fixture.db, "admin");
    publicDb = createD1DataClient(fixture.db, "public");
    const posts = await member.from("posts").insert([
      {
        id: "a",
        title: "First",
        slug: "first",
        content_markdown: "reading",
        status: "published",
        published_at: "2020-01-01T00:00:00Z",
      },
      {
        id: "b",
        title: "Second",
        slug: "second",
        content_markdown: "draft",
        status: "draft",
      },
      {
        id: "c",
        title: "Scheduled",
        slug: "third",
        content_markdown: "future",
        status: "published",
        published_at: "2999-01-01T00:00:00Z",
      },
    ]);
    expect(posts.error).toBeNull();
    await member.from("tags").insert({ id: "t", name: "Tag", slug: "tag" });
    await member
      .from("post_tags")
      .insert(["a", "b", "c"].map((post_id) => ({ post_id, tag_id: "t" })));
  });
  afterEach(() => fixture.sqlite.close());

  it("keeps content and options on reinitialization", async () => {
    await member
      .from("site_settings")
      .update({
        social_links: { blog: "https://example.com" },
        comments_enabled: false,
      })
      .eq("id", "main");
    await initializeD1Schema(fixture.db);
    const settings = await publicDb.from("site_settings").select("*").single();
    expect(settings.data).toMatchObject({
      social_links: { blog: "https://example.com" },
      comments_enabled: false,
    });
    expect(settings.data).not.toHaveProperty("mcp_enabled");
    const results = await createRepositories(member).posts.listAdmin(1, 1);
    expect(results.items).toHaveLength(1);
    expect(results.total).toBe(3);
  });

  it("preserves article embeddings and the published-only rule across indexes", async () => {
    const { posts, tags } = createRepositories(publicDb);
    const result = await posts.list();
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({
      id: "a",
      tags: [{ slug: "tag" }],
    });
    expect(result.items[0]).not.toHaveProperty("content_markdown");
    expect(result.items[0]).not.toHaveProperty("noindex");
    expect((await posts.listByTag("tag")).items).toMatchObject([
      { id: "a", tags: [{ id: "t" }] },
    ]);
    expect(await tags.listWithPostCounts()).toMatchObject([
      { id: "t", post_count: 1 },
    ]);
    expect((await publicDb.from("post_tags").select("post_id")).data).toEqual([
      { post_id: "a" },
    ]);
  });

  it("retains escaped search terms and filters as bound values", async () => {
    await member.from("posts").update({ title: '100%, "Quiet"' }).eq("id", "a");
    expect(
      await createRepositories(member).posts.searchAdmin('%, "Quiet"'),
    ).toMatchObject([{ id: "a" }]);
    expect(
      await createRepositories(member).posts.findSlugsByPrefix("second"),
    ).toEqual(["second"]);
  });

  it("returns a public receipt and only shows approved comments", async () => {
    const submitted = await publicDb
      .from("comments")
      .insert({
        post_id: "a",
        author_email: "reader@example.com",
        content: "Hello",
        status: "pending",
      })
      .select()
      .single();
    expect(submitted.error).toBeNull();
    expect(submitted.data).toMatchObject({
      content: "Hello",
      status: "pending",
    });
    expect(submitted.data).not.toHaveProperty("author_email");
    expect((await publicDb.from("comments").select("*")).data).toEqual([]);
    const approved = await member
      .from("comments")
      .update({ status: "approved" })
      .eq("id", submitted.data.id)
      .select("*, posts(slug)")
      .single();
    expect(approved.data).toMatchObject({
      status: "approved",
      posts: { slug: "first" },
    });
    const visible = await publicDb.from("comments").select("*");
    expect(visible.data).toHaveLength(1);
    expect(visible.data?.[0]).not.toHaveProperty("ip_hash");
    expect(
      (
        await publicDb
          .from("comments")
          .insert({ post_id: "b", content: "hidden" })
      ).error,
    ).toBeTruthy();
  });

  it("reserves administrative data and mutations for authenticated callers", async () => {
    expect(
      (await publicDb.from("admin_profiles").select("*")).error,
    ).toBeTruthy();
    expect(
      (await publicDb.from("site_settings").update({ comments_enabled: false }))
        .error,
    ).toBeTruthy();
    expect((await member.from("d1_owner").select("*")).error).toBeTruthy();
    expect(
      (
        await publicDb
          .from("newsletter_subscribers")
          .insert({ email: "unused@example.com" })
      ).error,
    ).toBeTruthy();
    expect(
      (await publicDb.from("view_events").insert({ post_id: "a" })).error,
    ).toBeNull();
    expect(
      (await publicDb.from("view_events").insert({ post_id: "b" })).error,
    ).toBeTruthy();
  });

  it("returns OAuth metadata with typed arrays, booleans and its associated client", async () => {
    await fixture.db.query(
      "INSERT INTO d1_owner VALUES (1, 'owner', 'owner@example.com', 'test', 1, ?)",
      [new Date().toISOString()],
    );
    const oauth = await member
      .from("mcp_oauth_clients")
      .insert({
        client_id: "client",
        name: "Editor",
        redirect_uris: ["https://example.com/redirect"],
        scopes: ["posts:read"],
        client_metadata: { category: "demo" },
      })
      .select("*")
      .single();
    expect(oauth.data).toMatchObject({
      enabled: true,
      scopes: ["posts:read"],
      client_metadata: { category: "demo" },
    });
    expect(oauth.data.id).toMatch(/^[a-f0-9-]{36}$/);
    await member.from("mcp_oauth_tokens").insert({
      client_id: "client",
      user_id: "owner",
      token_hash: "token",
      refresh_token_hash: "refresh",
      resource: "test",
      expires_at: "2030-01-01T00:00:00Z",
      refresh_expires_at: "2030-01-01T00:00:00Z",
    });
    const active = await member
      .from("mcp_oauth_tokens")
      .select("*,mcp_oauth_clients(name,enabled)")
      .is("revoked_at", null)
      .single();
    expect(active.data).toMatchObject({
      mcp_oauth_clients: { name: "Editor", enabled: true },
    });
    const revoked = await member
      .from("mcp_oauth_tokens")
      .update({ revoked_at: "2026-01-01T00:00:00Z" })
      .or("token_hash.eq.other,refresh_token_hash.eq.refresh")
      .select("id");
    expect(revoked.data).toHaveLength(1);
  });

  it("rolls back a multi-row write on a foreign-key failure", async () => {
    await member
      .from("tags")
      .insert({ id: "valid", name: "Valid", slug: "valid" });
    const result = await member.from("post_tags").insert([
      { post_id: "a", tag_id: "valid" },
      { post_id: "b", tag_id: "missing" },
    ]);
    expect(result.error?.code).toBe("23503");
    expect(
      (await member.from("post_tags").select("post_id")).data,
    ).toHaveLength(3);
  });
});
