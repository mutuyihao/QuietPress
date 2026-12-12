import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRepositories } from "@/lib/db";
import { createD1DataClient } from "@/lib/db/d1";
import {
  mapNestedPostSummary,
  POST_WITH_TAGS_SELECT,
} from "@/lib/db/supabase/posts";
import {
  POST_SUMMARY_COLUMNS,
  POST_SUMMARY_SELECT,
} from "@/lib/db/post-projections";
import type { D1Executor } from "@/lib/db/d1/transport";
import { openTestD1 } from "../helpers/d1";

const body = "BodyOnlyToken 正文不应随列表传输。\n".repeat(1000);
const summaryKeys = [
  "id",
  "title",
  "slug",
  "excerpt",
  "status",
  "reading_time_minutes",
  "views_count",
  "published_at",
  "created_at",
  "updated_at",
  "content_version",
  "tags",
].sort();
const excluded = [
  "content_markdown",
  "cover_image_url",
  "seo_title",
  "seo_description",
  "canonical_url",
  "noindex",
  "author_id",
];

describe("article summary read models", () => {
  let fixture: Awaited<ReturnType<typeof openTestD1>>;
  beforeEach(async () => {
    fixture = await openTestD1();
    await fixture.db.batch([
      ...[
        ["a", "Visible", "published", "2020-01-01T00:00:00.000Z"],
        ["b", "Draft", "draft", null],
        ["c", "Future", "published", "2999-01-01T00:00:00.000Z"],
      ].map(([id, title, status, publishedAt]) => ({
        sql: "INSERT INTO posts(id,title,slug,excerpt,content_markdown,status,published_at,cover_image_url,seo_title) VALUES(?,?,?,'Excerpt',?,?,?,'https://example.test/cover.png','SEO title')",
        params: [id, title, id, body, status, publishedAt],
      })),
      { sql: "INSERT INTO tags(id,name,slug) VALUES('t','Tag','tag')" },
      {
        sql: "INSERT INTO post_tags(post_id,tag_id) VALUES('a','t'),('b','t'),('c','t')",
      },
    ]);
  });
  afterEach(() => fixture.sqlite.close());

  it("returns only summary fields from public, tag, admin and admin search reads while detail remains complete", async () => {
    const reader = createRepositories(
      createD1DataClient(fixture.db, "public"),
    ).posts;
    const admin = createRepositories(
      createD1DataClient(fixture.db, "admin"),
    ).posts;
    const publicPage = await reader.list();
    const tagPage = await reader.listByTag("tag");
    const adminPage = await admin.listAdmin();
    const search = await admin.searchAdmin("BodyOnlyToken");
    expect(publicPage.items.map((post) => post.id)).toEqual(["a"]);
    expect(tagPage.items.map((post) => post.id)).toEqual(["a"]);
    expect(search).toHaveLength(3);
    for (const post of [
      ...publicPage.items,
      ...tagPage.items,
      ...adminPage.items,
      ...search,
    ]) {
      expect(Object.keys(post).sort()).toEqual(summaryKeys);
      for (const key of excluded) expect(post).not.toHaveProperty(key);
      expect(post.tags).toEqual([{ id: "t", name: "Tag", slug: "tag" }]);
    }
    expect(await admin.getById("a")).toMatchObject({
      content_markdown: body,
      cover_image_url: "https://example.test/cover.png",
      seo_title: "SEO title",
    });
    expect(await reader.getBySlug("a")).toMatchObject({
      content_markdown: body,
      tags: [{ created_at: expect.any(String) }],
    });
  });

  it("omits large fields in the database RPC response itself, before repository mapping", async () => {
    const client = createD1DataClient(fixture.db, "admin");
    const result = await client.rpc("quietpress_admin_posts", {});
    expect(result.error).toBeNull();
    expect(result.data.items).toHaveLength(3);
    for (const row of result.data.items) {
      for (const key of excluded) expect(row).not.toHaveProperty(key);
      expect(Object.keys(row.post_tags[0].tags).sort()).toEqual([
        "id",
        "name",
        "slug",
      ]);
    }
    expect(JSON.stringify(result.data)).not.toContain("BodyOnlyToken");
  });

  it("does not retain unexpected full fields when mapping an older or broader row", async () => {
    const client = createD1DataClient(fixture.db, "admin");
    const { data } = await client
      .from("posts")
      .select(POST_WITH_TAGS_SELECT)
      .eq("id", "a")
      .single();
    const summary = mapNestedPostSummary(data);
    expect(Object.keys(summary).sort()).toEqual(summaryKeys);
    expect(summary).not.toHaveProperty("content_markdown");
    expect(summary.tags[0]).not.toHaveProperty("created_at");
    expect(POST_SUMMARY_SELECT.split(",post_tags")[0].split(",")).toEqual([
      ...POST_SUMMARY_COLUMNS,
    ]);
  });

  it("returns the actual public search shape without inventing body or status fields", async () => {
    const result = await createRepositories(
      createD1DataClient(fixture.db, "public"),
    ).posts.search("Visible");
    expect(result).toHaveLength(1);
    expect(Object.keys(result[0]).sort()).toEqual(
      [
        "id",
        "title",
        "slug",
        "excerpt",
        "created_at",
        "published_at",
        "tags",
      ].sort(),
    );
    expect(result[0]).toMatchObject({
      id: "a",
      tags: [{ id: "t", name: "Tag", slug: "tag" }],
    });
  });

  it("reads every sitemap entry beyond 1000 without loading body, tags or counts", async () => {
    await fixture.db.batch(
      Array.from({ length: 1005 }, (_, index) => ({
        sql: "INSERT INTO posts(id,title,slug,content_markdown,status,published_at) VALUES(?,?,?,'Sitemap body','published','2020-01-01T00:00:00.000Z')",
        params: [
          `s${String(index).padStart(4, "0")}`,
          `Post ${index}`,
          `post-${index}`,
        ],
      })),
    );
    const sql: string[] = [];
    const observed: D1Executor = {
      query: async (query, params) => {
        sql.push(query);
        return fixture.db.query(query, params);
      },
      batch: async (statements) => {
        sql.push(...statements.map((statement) => statement.sql));
        return fixture.db.batch(statements);
      },
    };
    await fixture.db.query("UPDATE posts SET noindex=1 WHERE slug='post-17'");
    const result = await createRepositories(
      createD1DataClient(observed, "public"),
    ).posts.listSitemap();
    expect(result).toHaveLength(1005);
    expect(new Set(result.map((post) => post.slug)).size).toBe(1005);
    expect(
      result.some((post) => ["b", "c", "post-17"].includes(post.slug)),
    ).toBe(false);
    expect(
      result.every(
        (post) => Object.keys(post).sort().join(",") === "slug,updated_at",
      ),
    ).toBe(true);
    expect(sql).toHaveLength(2);
    expect(sql.join("\n")).not.toMatch(/content_markdown|post_tags|count\(/i);
    expect(sql[1]).toContain('posts."id" > ?');
  });
});
