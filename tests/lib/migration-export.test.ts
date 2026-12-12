import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createD1DataClient } from "@/lib/db/d1/client";
import {
  createQuietPressExport,
  ExportSizeError,
} from "@/lib/migration/export";
import { createMigrationPreview } from "@/lib/migration/preview";
import { parseQuietPressPackageFromRequest } from "@/lib/migration/utils";
import { MAX_IMPORT_JSON_BYTES } from "@/lib/migration/limits";
import { openTestD1 } from "../helpers/d1";

const storage = vi.hoisted(() => ({ configured: false, listFiles: vi.fn() }));
vi.mock("@/lib/storage", () => ({
  normalizeStorageProvider: (name: string) => name,
  getStorageProviderEnvironmentStatus: () => ({
    configured: storage.configured,
  }),
  getStorageProvider: async () => ({ listFiles: storage.listFiles }),
}));

describe("portable content exports", () => {
  let fixture: Awaited<ReturnType<typeof openTestD1>>;
  beforeEach(async () => {
    fixture = await openTestD1();
    storage.configured = false;
  });
  afterEach(() => fixture.sqlite.close());
  const client = () => createD1DataClient(fixture.db, "admin");

  it("includes images found only in the about page in the v1 media inventory", async () => {
    await fixture.db.query("UPDATE site_settings SET about_content=?", [
      "![about](https://source.example/portrait.png)",
    ]);
    const exported = await createQuietPressExport(client());
    expect(exported.meta.counts.media).toBe(1);
    expect(exported.media[0]).toMatchObject({
      url: "https://source.example/portrait.png",
      post_slug: null,
    });
  });

  it("distinguishes an empty site from an unavailable source", async () => {
    const empty = await createQuietPressExport(client());
    expect(empty.meta.counts).toEqual({ posts: 0, tags: 0, media: 0 });
    await fixture.db.query("DROP TABLE post_tags");
    await expect(createQuietPressExport(client())).rejects.toThrow("post_tags");
  });

  it("exports all pages, relationships, and the actual state of the media inventory", async () => {
    const seq =
      "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 1005)";
    await fixture.db.query(
      `${seq} INSERT INTO posts(id,slug,title,content_markdown) SELECT i, 'slug-'||i, '标题'||i, '![cover](https://media.example/a.jpg)' FROM n`,
    );
    await fixture.db.query(
      `${seq} INSERT INTO tags(id,slug,name) SELECT i, 'tag-'||i, '标签'||i FROM n`,
    );
    await fixture.db.query(
      "INSERT INTO post_tags (post_id,tag_id) SELECT id,id FROM posts",
    );
    const exported = await createQuietPressExport(client());
    expect(exported.meta).toMatchObject({
      counts: { posts: 1005, tags: 1005, media: 1 },
      media_library: "unconfigured",
    });
    expect(
      exported.posts.find((post) => post.slug === "slug-1005")?.tag_slugs,
    ).toEqual(["tag-1005"]);
    const parsed = await parseQuietPressPackageFromRequest(
      new Request("http://localhost", {
        method: "POST",
        body: JSON.stringify(exported),
      }),
    );
    const preview = await createMigrationPreview(client(), parsed);
    expect(preview.conflicts.posts).toHaveLength(1005);
    expect(preview.warnings.join(" ")).toContain("未列举");
  });

  it("aborts if the second page cannot be read", async () => {
    await fixture.db.query(
      "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 201) INSERT INTO tags(id,slug,name) SELECT i,'tag-'||i,'tag' FROM n",
    );
    const db = {
      ...fixture.db,
      batch: vi.fn(
        async (statements: Parameters<typeof fixture.db.batch>[0]) => {
          if (
            statements.some(
              (s) => s.sql.includes('FROM "tags"') && s.params?.at(-1) === 200,
            )
          )
            throw new Error("source query failed");
          return fixture.db.batch(statements);
        },
      ),
    };
    await expect(
      createQuietPressExport(createD1DataClient(db, "admin")),
    ).rejects.toThrow("tags");
  });

  it("distinguishes an unconfigured bucket from a failing configured bucket", async () => {
    storage.configured = true;
    storage.listFiles
      .mockRejectedValueOnce(new Error("listing unavailable"))
      .mockResolvedValueOnce([]);
    await expect(createQuietPressExport(client())).rejects.toThrow(
      "listing unavailable",
    );
    expect((await createQuietPressExport(client())).meta.media_library).toBe(
      "complete",
    );
  });

  it("reserves space for the actual import envelope when the package by itself would fit", async () => {
    await fixture.db.query(
      "INSERT INTO posts(id,title,slug,content_markdown) VALUES('p','Title','slug','x')",
    );
    const base = await createQuietPressExport(client());
    const bytes = Buffer.byteLength(JSON.stringify(base), "utf8");
    // Keep the raw file exactly 12 bytes under the cap; the conflict map no longer fits.
    const content = "x".repeat(MAX_IMPORT_JSON_BYTES - bytes - 11);
    await fixture.db.query("UPDATE posts SET content_markdown=? WHERE id='p'", [
      content,
    ]);
    await expect(createQuietPressExport(client())).rejects.toBeInstanceOf(
      ExportSizeError,
    );
  });
});
