import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { createRepositories } from "@/lib/db";
import type { DataClient } from "@/lib/db/data-client";
import type { D1Executor, D1Statement } from "@/lib/db/d1/transport";

/** Independent correctness fixture: the strongest candidate is inserted after 1,105 weaker ones. */
export async function verifyPublicReadContract(
  db: D1Executor,
  reader: DataClient,
) {
  const prefix = randomUUID();
  const tagA = randomUUID(),
    tagB = randomUUID(),
    empty = randomUUID(),
    privateOnly = randomUUID();
  const idFor = (index: number) =>
    `${prefix.slice(0, 24)}${index.toString(16).padStart(12, "0")}`;
  const current = idFor(0),
    winner = idFor(2000),
    bestA = idFor(2001),
    bestB = idFor(2002);
  const fillers = Array.from({ length: 1105 }, (_, index) => idFor(index + 1));
  const tags = [
    { id: tagA, slug: `${prefix}-a`, name: "Contract A" },
    { id: tagB, slug: `${prefix}-b`, name: "Contract B" },
    { id: empty, slug: `${prefix}-empty`, name: "Contract empty" },
    {
      id: privateOnly,
      slug: `${prefix}-private`,
      name: "Contract private only",
    },
  ];
  const extraEmptyTags = Array.from({ length: 1001 }, (_, index) => ({
    id: randomUUID(),
    slug: `${prefix}-zero-${index}`,
    name: `Empty group ${index}`,
  }));
  const statements: D1Statement[] = [...tags, ...extraEmptyTags].map((tag) => ({
    sql: "INSERT INTO tags(id,name,slug) VALUES(?,?,?)",
    params: [tag.id, tag.name, tag.slug],
  }));
  const post = (id: string, status: string, date: string, links: string[]) => {
    statements.push({
      sql: "INSERT INTO posts(id,title,slug,content_markdown,status,published_at) VALUES(?,?,?,'CONTRACT_PRIVATE_BODY_MARKER',?,?)",
      params: [id, `Public read ${id}`, `${prefix}-${id}`, status, date],
    });
    for (const tagId of links)
      statements.push({
        sql: "INSERT INTO post_tags(post_id,tag_id) VALUES(?,?)",
        params: [id, tagId],
      });
  };
  post(current, "published", "2023-01-01T00:00:00.000Z", [tagA, tagB]);
  for (const id of fillers)
    post(id, "published", "2022-01-01T00:00:00.000Z", [tagA]);
  post(winner, "published", "2020-01-01T00:00:00.000Z", [tagA, tagB]);
  post(bestA, "published", "2024-01-01T00:00:00.000Z", [tagA]);
  post(bestB, "published", "2025-01-01T00:00:00.000Z", [tagB]);
  for (const [status, date] of [
    ["draft", "2025-02-01T00:00:00.000Z"],
    ["published", "2099-01-01T00:00:00.000Z"],
    ["archived", "2025-03-01T00:00:00.000Z"],
  ])
    post(randomUUID(), status, date, [tagA, tagB, privateOnly]);
  for (let offset = 0; offset < statements.length; offset += 100)
    await db.batch(statements.slice(offset, offset + 100));
  // Physical duplicate links are rejected/ignored by the relation key, and
  // duplicate requested tag IDs must not overweight an otherwise weaker article.
  await db.query(
    "INSERT INTO post_tags(post_id,tag_id) VALUES(?,?) ON CONFLICT DO NOTHING",
    [winner, tagA],
  );
  const related = await reader.rpc("quietpress_related_posts", {
    current_post_id: current,
    tag_ids: [tagA, tagA, tagA, tagB],
    limit_count: 3,
  });
  expect(related.error).toBeNull();
  expect(related.data.map((row: { id: string }) => row.id)).toEqual([
    winner,
    bestB,
    bestA,
  ]);
  expect(related.data[0]).not.toHaveProperty("content_markdown");
  expect(
    new Set(
      related.data[0].post_tags.map(
        (item: { tags: { id: string } }) => item.tags.id,
      ),
    ),
  ).toEqual(new Set([tagA, tagB]));
  const withoutTags = await reader.rpc("quietpress_related_posts", {
    current_post_id: current,
    tag_ids: [],
    limit_count: 3,
  });
  expect(withoutTags.error).toBeNull();
  expect(withoutTags.data).toEqual([]);

  const repositories = createRepositories(reader);
  const counts = await repositories.tags.listWithPostCounts();
  const byId = new Map(counts.map((tag) => [tag.id, tag.post_count]));
  expect(byId.get(tagA)).toBe(1108);
  expect(byId.get(tagB)).toBe(3);
  expect(byId.get(empty)).toBe(0);
  expect(byId.get(privateOnly)).toBe(0);
  expect(extraEmptyTags.every((tag) => byId.get(tag.id) === 0)).toBe(true);
  expect(counts.length).toBeGreaterThanOrEqual(1005);
  const expected = [bestA, current, ...[...fillers].sort().reverse(), winner];
  const actual: string[] = [];
  for (let page = 1; page <= 12; page++) {
    const result = await repositories.posts.listByTag(tags[0].slug, page, 100);
    expect(result).toMatchObject({
      total: 1108,
      page,
      pageSize: 100,
      totalPages: 12,
    });
    for (const item of result.items) {
      expect(item).not.toHaveProperty("content_markdown");
      expect(item.tags.some((tag) => tag.id === tagA)).toBe(true);
    }
    actual.push(...result.items.map((item) => item.id));
  }
  expect(actual).toEqual(expected);
  expect(new Set(actual).size).toBe(1108);
  expect(
    await repositories.posts.listByTag(tags[0].slug, 13, 100),
  ).toMatchObject({ items: [], total: 1108, totalPages: 12 });
  const priority = await reader.rpc("quietpress_posts_by_tag", {
    tag_slugs: [tags[2].slug, tags[0].slug],
    page_number: 1,
    page_size: 10,
  });
  expect(priority.error).toBeNull();
  expect(priority.data).toMatchObject({ items: [], total: 0 });
  expect(
    await repositories.posts.listByTag(`${prefix}-missing`, 1, 10),
  ).toMatchObject({ items: [], total: 0 });
}
