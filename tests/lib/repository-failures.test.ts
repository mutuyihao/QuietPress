import { describe, expect, it } from "vitest";
import { createRepositories } from "@/lib/db";
import type { DataClient } from "@/lib/db/data-client";

function client(result: { data: unknown; error: unknown; count?: number }) {
  const query = new Proxy(
    {},
    {
      get(_target, name) {
        if (name === "then")
          return Promise.resolve(result).then.bind(Promise.resolve(result));
        return () => query;
      },
    },
  );
  return {
    from: () => query,
    rpc: () => Promise.resolve(result),
  } as unknown as DataClient;
}

describe("repository read failures", () => {
  const cases = [
    ["post list", (db: DataClient) => createRepositories(db).posts.list()],
    [
      "post lookup",
      (db: DataClient) => createRepositories(db).posts.getBySlug("existing"),
    ],
    ["archive", (db: DataClient) => createRepositories(db).posts.listArchive()],
    ["tag list", (db: DataClient) => createRepositories(db).tags.list()],
    [
      "tag lookup",
      (db: DataClient) => createRepositories(db).tags.getBySlug("existing"),
    ],
    ["settings", (db: DataClient) => createRepositories(db).settings.get()],
  ] as const;

  it.each(cases)(
    "rejects a failed %s instead of returning cacheable empty content",
    async (_name, read) => {
      const db = client({
        data: null,
        error: { message: "database unavailable", code: "08006" },
      });
      await expect(read(db)).rejects.toThrow("database unavailable");
    },
  );

  it("still distinguishes successful missing rows from read failures", async () => {
    const repos = createRepositories(client({ data: null, error: null }));
    expect(await repos.posts.getBySlug("missing")).toBeNull();
    expect(await repos.tags.getBySlug("missing")).toBeNull();
    expect(await repos.settings.get()).toBeNull();
  });

  it("does not return partial tag counts when a later page fails", async () => {
    const db = client({
      data: null,
      error: { message: "database unavailable" },
    });
    const original = db.from;
    db.from = ((table: string) =>
      table === "tags"
        ? client({
            data: [{ id: "t", slug: "tag", name: "Tag" }],
            error: null,
          }).from(table)
        : original(table)) as DataClient["from"];
    await expect(
      createRepositories(db).tags.listWithPostCounts(),
    ).rejects.toThrow("database unavailable");
  });
});
