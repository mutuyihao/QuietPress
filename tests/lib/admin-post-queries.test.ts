import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { createRepositories } from "@/lib/db";
import { createD1DataClient } from "@/lib/db/d1";
import {
  createPostgresDataClient,
  getPostgresExecutor,
  initializePostgresSchema,
} from "@/lib/db/postgres";
import type { DataClient } from "@/lib/db/data-client";
import { openTestD1 } from "../helpers/d1";

describe("admin queries across the entire library", () => {
  let fixture: Awaited<ReturnType<typeof openTestD1>>;
  let admin: DataClient;
  beforeEach(async () => {
    fixture = await openTestD1();
    admin = createD1DataClient(fixture.db, "admin");
    await fixture.db.batch(
      Array.from({ length: 151 }, (_, index) => ({
        sql: "INSERT INTO posts(id,title,slug,excerpt,content_markdown,status,views_count,updated_at) VALUES(?,?,?,?,?,?,?,?)",
        params: [
          `p${String(index).padStart(3, "0")}`,
          index === 0
            ? "Needle on the last page"
            : index === 11
              ? '100%_done\\vault, "quoted"'
              : `Article ${index}`,
          `article-${index}`,
          index === 10 ? "A needle in the excerpt" : null,
          "Only-in-body",
          ["draft", "scheduled", "published", "archived"][index % 4],
          1000 - index,
          "2026-01-01T00:00:00.000Z",
        ],
      })),
    );
    await fixture.db.batch([
      {
        sql: "INSERT INTO tags(id,name,slug) VALUES('a','Rare label A','a'),('b','Rare label B','b')",
      },
      {
        sql: "INSERT INTO post_tags(post_id,tag_id) VALUES('p001','a'),('p001','b'),('p002','a'),('p005','b')",
      },
    ]);
  });
  afterEach(() => fixture.sqlite.close());

  it("keeps equal-timestamp pagination stable and retains all status counts on every page", async () => {
    const posts = createRepositories(admin).posts;
    const pages = await Promise.all(
      [1, 2, 3, 4].map((page) => posts.listAdmin(page, 50)),
    );
    expect(pages.map((page) => page.items.length)).toEqual([50, 50, 50, 1]);
    expect(
      new Set(pages.flatMap((page) => page.items.map((post) => post.id))).size,
    ).toBe(151);
    expect(pages[0].items[0].id).toBe("p150");
    expect(pages[3].items[0]).toMatchObject({ id: "p000" });
    expect(pages[3].items[0]).not.toHaveProperty("content_markdown");
    for (const page of pages)
      expect(page).toMatchObject({
        total: 151,
        totalPages: 4,
        statusCounts: {
          all: 151,
          draft: 38,
          scheduled: 38,
          published: 38,
          archived: 37,
        },
      });
  });

  it("finds title and excerpt matches outside the current page", async () => {
    const posts = createRepositories(admin).posts;
    const result = await posts.listAdmin(1, 50, { query: "  NEEDLE  " });
    expect(result.items.map((post) => post.id)).toEqual(["p010", "p000"]);
    expect(result).toMatchObject({
      total: 2,
      statusCounts: { all: 2, draft: 1, published: 1 },
    });
    expect(
      (await posts.listAdmin(1, 50, { query: "Only-in-body" })).total,
    ).toBe(0);
  });

  it("matches tags without duplicate posts and counts query matches before filtering by status", async () => {
    const posts = createRepositories(admin).posts;
    const result = await posts.listAdmin(1, 1, {
      query: "Rare label",
      status: "scheduled",
    });
    expect(result).toMatchObject({
      total: 2,
      totalPages: 2,
      statusCounts: {
        all: 3,
        draft: 0,
        scheduled: 2,
        published: 1,
        archived: 0,
      },
    });
    expect(result.items[0].id).toBe("p005");
    const second = await posts.listAdmin(2, 1, {
      query: "Rare label",
      status: "scheduled",
    });
    expect(second.items[0]).toMatchObject({
      id: "p001",
      tags: expect.arrayContaining([
        {
          id: "a",
          name: "Rare label A",
          slug: "a",
        },
      ]),
    });
    expect(second.items[0].tags).toHaveLength(2);
    const beyond = await posts.listAdmin(99, 1, {
      query: "Rare label",
      status: "scheduled",
    });
    expect(beyond.items).toEqual([]);
    expect(beyond.total).toBe(2);
  });

  it("treats wildcard, backslash and SQL punctuation as literal input", async () => {
    const posts = createRepositories(admin).posts;
    expect(
      (
        await posts.listAdmin(1, 50, { query: '%_done\\vault, "quoted"' })
      ).items.map((post) => post.id),
    ).toEqual(["p011"]);
    expect(
      (await posts.listAdmin(1, 50, { query: "%' OR 1=1 --" })).items,
    ).toEqual([]);
  });

  it("rejects public access and invalid statuses", async () => {
    const reader = createRepositories(createD1DataClient(fixture.db, "public"));
    await expect(reader.posts.listAdmin()).rejects.toThrow("Unauthorized");
    expect(
      (await admin.rpc("quietpress_admin_posts", { filter_status: "invalid" }))
        .error,
    ).toBeTruthy();
  });

  it("summarizes all 151 posts and returns the globally most popular five", async () => {
    const result = await admin.rpc("get_admin_post_summary");
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({
      totalPosts: 151,
      totalViews: 139675,
      draftsCount: 38,
      totalTags: 2,
    });
    expect(result.data.topPosts.map((post: { id: string }) => post.id)).toEqual(
      ["p000", "p001", "p002", "p003", "p004"],
    );
  });
});

const url = process.env.QUIETPRESS_TEST_POSTGRES_URL;
describe.skipIf(!url)("native PostgreSQL admin query contract", () => {
  let db: ReturnType<typeof getPostgresExecutor>;
  let admin: DataClient;
  const ids = [randomUUID(), randomUUID(), randomUUID()].sort();
  const marker = randomUUID();
  const tagId = randomUUID();
  beforeAll(async () => {
    db = getPostgresExecutor(url!);
    await initializePostgresSchema(db);
    admin = createPostgresDataClient(db, "admin");
    await db.batch([
      {
        sql: "INSERT INTO tags(id,name,slug) VALUES(?,?,?)",
        params: [tagId, marker + "%_", marker],
      },
      ...ids.map((id, index) => ({
        sql: "INSERT INTO posts(id,title,slug,content_markdown,status,updated_at) VALUES(?,?,?,'Body',?,'2026-01-01T00:00:00.000Z')",
        params: [
          id,
          "PG contract",
          marker + index,
          index === 1 ? "draft" : "published",
        ],
      })),
      ...ids.map((id) => ({
        sql: "INSERT INTO post_tags(post_id,tag_id) VALUES(?,?)",
        params: [id, tagId],
      })),
    ]);
  });
  afterAll(async () => {
    if (!db) return;
    await db.batch([
      ...ids.map((id) => ({
        sql: "DELETE FROM posts WHERE id=?",
        params: [id],
      })),
      { sql: "DELETE FROM tags WHERE id=?", params: [tagId] },
    ]);
    await db.close();
  });
  it("uses the same literal tag search, status counts, typed embeddings and stable page order", async () => {
    const posts = createRepositories(admin).posts;
    const first = await posts.listAdmin(1, 1, {
      query: marker + "%_",
      status: "published",
    });
    const second = await posts.listAdmin(2, 1, {
      query: marker + "%_",
      status: "published",
    });
    expect(first).toMatchObject({
      total: 2,
      totalPages: 2,
      statusCounts: {
        all: 3,
        draft: 1,
        published: 2,
        scheduled: 0,
        archived: 0,
      },
    });
    expect(first.items[0]).toMatchObject({
      id: ids[2],
      tags: [{ id: tagId }],
    });
    expect(second.items[0].id).toBe(ids[0]);
    expect(
      (
        await createPostgresDataClient(db, "public").rpc(
          "quietpress_admin_posts",
        )
      ).error,
    ).toBeTruthy();
  });
});
