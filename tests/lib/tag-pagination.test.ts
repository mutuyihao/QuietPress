import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRepositories } from "@/lib/db";
import { createD1DataClient } from "@/lib/db/d1";
import { openTestD1 } from "../helpers/d1";
import { createClient } from "@supabase/supabase-js";

describe("tag article pagination", () => {
  let fixture: Awaited<ReturnType<typeof openTestD1>>;
  beforeEach(async () => {
    fixture = await openTestD1();
    const db = createD1DataClient(fixture.db, "admin");
    await db.from("tags").insert({ id: "t", name: "Tag", slug: "tag" });
    const rows = Array.from({ length: 205 }, (_, index) => ({
      id: String(index).padStart(3, "0"),
      title: `Post ${index}`,
      slug: `post-${index}`,
      content_markdown: "body",
      status: "published",
      published_at: "2020-01-01T00:00:00Z",
    }));
    expect((await db.from("posts").insert(rows)).error).toBeNull();
    await db
      .from("post_tags")
      .insert(rows.map((post) => ({ post_id: post.id, tag_id: "t" })));
  });
  afterEach(() => fixture.sqlite.close());

  it("offers every article beyond 200 in stable pages even when publication dates tie", async () => {
    const repo = createRepositories(
      createD1DataClient(fixture.db, "public"),
    ).posts;
    const allIds: string[] = [];
    for (let page = 1; page <= 21; page++) {
      const result = await repo.listByTag("tag", page, 10);
      expect(result).toMatchObject({
        total: 205,
        page,
        pageSize: 10,
        totalPages: 21,
      });
      allIds.push(...result.items.map((post) => post.id));
    }
    expect(allIds).toEqual(
      Array.from({ length: 205 }, (_, i) => String(204 - i).padStart(3, "0")),
    );
    expect(new Set(allIds).size).toBe(205);
  });

  it("selects the newest article before limiting the RSS-sized first page", async () => {
    const db = createD1DataClient(fixture.db, "admin");
    await db
      .from("posts")
      .update({ published_at: "2021-01-01T00:00:00Z" })
      .eq("id", "000");
    const repo = createRepositories(
      createD1DataClient(fixture.db, "public"),
    ).posts;
    const result = await repo.listByTag("tag", 1, 20);
    expect(result.items).toHaveLength(20);
    expect(result.items[0].id).toBe("000");
    expect(result.items[1].id).toBe("204");
  });

  it("sends one stable pagination RPC through the real Supabase SDK", async () => {
    const requests: Request[] = [];
    const db = createClient("https://project.supabase.co", "public-test", {
      auth: { persistSession: false },
      global: {
        fetch: async (input, init) => {
          requests.push(new Request(input, init));
          return new Response(
            JSON.stringify({
              total: 205,
              items: [{ id: "last", slug: "last", post_tags: [] }],
            }),
            {
              headers: {
                "content-type": "application/json",
                "content-range": "200-200/205",
              },
            },
          );
        },
      },
    });
    const result = await createRepositories(db).posts.listByTag("tag", 21, 10);
    expect(result.total).toBe(205);
    expect(result.items[0].id).toBe("last");
    expect(requests).toHaveLength(1);
    expect(new URL(requests[0].url).pathname).toBe(
      "/rest/v1/rpc/quietpress_posts_by_tag",
    );
    expect(await requests[0].json()).toEqual({
      tag_slugs: ["tag"],
      page_number: 21,
      page_size: 10,
    });
  });
});
