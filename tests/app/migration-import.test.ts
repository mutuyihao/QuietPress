import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/admin/migration/import/route";
import { createD1DataClient } from "@/lib/db/d1";
import type { DataClient } from "@/lib/db/data-client";
import type {
  MigrationImportOptions,
  QuietPressExportV1,
} from "@/lib/migration/types";
import { openTestD1 } from "../helpers/d1";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  storage: vi.fn(),
  fetch: vi.fn(),
  process: vi.fn(),
}));
vi.mock("@/lib/admin-auth", () => ({ getAdminSession: mocks.session }));
vi.mock("@/lib/admin-rate-limit", () => ({
  enforceAdminRateLimit: vi.fn(async () => null),
}));
vi.mock("@/lib/csrf", () => ({ validateSameOriginRequest: () => null }));
vi.mock("@/lib/audit-log", () => ({
  logAdminAction: vi.fn(async () => undefined),
}));
vi.mock("@/lib/blog/revalidation", () => ({ revalidateAllContent: vi.fn() }));
vi.mock("@/lib/storage/active", () => ({ getActiveStorage: mocks.storage }));
vi.mock("@/lib/remote-image", () => ({ fetchRemoteImage: mocks.fetch }));
vi.mock("@/lib/image-processing", () => ({
  processImageBuffer: mocks.process,
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

const owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const operationId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const imageUrl = "https://source.example/image.png";
const packageData: QuietPressExportV1 = {
  meta: {
    app: "quietpress",
    version: 1,
    exported_at: "2026-01-01T00:00:00Z",
    source_url: null,
    counts: { posts: 1, tags: 0, media: 1 },
  },
  settings: null,
  tags: [],
  posts: [
    {
      title: "Imported",
      slug: "imported",
      excerpt: null,
      content_markdown: `![Image](${imageUrl})`,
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
      tag_slugs: [],
    },
  ],
  media: [
    {
      url: imageUrl,
      source: "post_content",
      post_slug: "imported",
      path: null,
      name: null,
      size: null,
      content_type: null,
      last_modified: null,
    },
  ],
};
const options: MigrationImportOptions = {
  importSettings: false,
  importMedia: true,
  postActions: { imported: "duplicate" },
  tagActions: {},
};

describe("migration import API with real SQLite commits", () => {
  let fixture: Awaited<ReturnType<typeof openTestD1>>;
  let db: DataClient;
  let upload: ReturnType<typeof vi.fn>;
  let remove: ReturnType<typeof vi.fn>;
  let stored: Set<string>;
  const call = (opts = options, identity: string | undefined = operationId) =>
    POST(
      new Request("https://blog.example/api/admin/migration/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operationId: identity,
          package: packageData,
          options: opts,
        }),
      }),
      undefined,
    );
  beforeEach(async () => {
    fixture = await openTestD1();
    await fixture.db.query(
      "INSERT INTO d1_owner(singleton,id,email,password_hash,created_at) VALUES(1,?,'owner@example.test','hash','2026-01-01')",
      [owner],
    );
    db = createD1DataClient(fixture.db, "admin", owner);
    stored = new Set();
    upload = vi.fn(
      async (_buffer: Buffer, _name: string, _mime: string, folder: string) => {
        const path = `${folder}/asset.png`;
        stored.add(path);
        return { path, url: `https://cdn.example/${path}` };
      },
    );
    remove = vi.fn(async (path: string) => {
      stored.delete(path);
    });
    mocks.session.mockResolvedValue({ user: { id: owner }, supabase: db });
    mocks.storage.mockResolvedValue({
      providerName: "local",
      settings: null,
      provider: { name: "local", upload, delete: remove, validate: () => null },
    });
    mocks.fetch.mockResolvedValue({
      buffer: Buffer.from("image"),
      contentType: "image/png",
    });
    mocks.process.mockResolvedValue({
      buffer: Buffer.from("image"),
      contentType: "image/png",
    });
  });
  afterEach(() => fixture.sqlite.close());

  function interceptRpc(
    handler: (name: string, args: Record<string, unknown>) => Promise<unknown>,
  ) {
    mocks.session.mockResolvedValue({
      user: { id: owner },
      supabase: { from: db.from, rpc: handler },
    });
  }

  it("recovers a commit whose response was lost, then replays the same operation without duplicates", async () => {
    let lost = false;
    interceptRpc(async (name, args) => {
      const result = await db.rpc(name, args);
      if (name === "quietpress_import_v2" && !result.error && !lost) {
        lost = true;
        throw new Error("Connection closed after database commit");
      }
      return result;
    });
    const first = await call();
    const firstBody = await first.json();
    expect(first.status).toBe(200);
    expect(firstBody.data.result).toMatchObject({
      operationId,
      replayed: true,
      database: { posts_created: 1 },
    });
    const retry = await call();
    expect(retry.status).toBe(200);
    expect((await retry.json()).data.result).toEqual(firstBody.data.result);
    expect(await fixture.db.query("SELECT count(*) AS n FROM posts")).toEqual([
      { n: 1 },
    ]);
    expect(
      await fixture.db.query("SELECT count(*) AS n FROM import_operations"),
    ).toEqual([{ n: 1 }]);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
    expect(stored.size).toBe(1);
    const [post] = await fixture.db.query("SELECT content_markdown FROM posts");
    expect(post.content_markdown).toContain(
      `https://cdn.example/${[...stored][0]}`,
    );
  });

  it("returns uncertainty without deleting committed media, then resolves on the same-ID retry", async () => {
    let committed = false,
      loseLookup = true;
    interceptRpc(async (name, args) => {
      if (name === "quietpress_import_receipt" && committed && loseLookup) {
        loseLookup = false;
        throw new Error("Receipt lookup unavailable");
      }
      const result = await db.rpc(name, args);
      if (name === "quietpress_import_v2" && !result.error) {
        committed = true;
        throw new Error("Commit response lost");
      }
      return result;
    });
    const failed = await call();
    expect(failed.status).toBe(503);
    expect((await failed.json()).error.code).toBe("MIGRATION_IMPORT_UNCERTAIN");
    expect(remove).not.toHaveBeenCalled();
    const retry = await call();
    expect(retry.status).toBe(200);
    expect((await retry.json()).data.result.replayed).toBe(true);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(await fixture.db.query("SELECT count(*) AS n FROM posts")).toEqual([
      { n: 1 },
    ]);
    expect(stored.size).toBe(1);
  });

  it("maps changed same-ID input to 409 before a second upload", async () => {
    expect((await call()).status).toBe(200);
    const conflict = await call({ ...options, importSettings: true });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe("IMPORT_REQUEST_REUSED");
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    "maps a confirmed rollback and cleanup failure (cleanupFails=%s)",
    async (cleanupFails) => {
      if (cleanupFails)
        remove.mockRejectedValue(new Error("Storage deletion failed"));
      interceptRpc(async (name, args) =>
        name === "quietpress_import_v2"
          ? {
              data: null,
              error: { code: "23503", message: "Rejected transaction" },
            }
          : await db.rpc(name, args),
      );
      const response = await call();
      expect(response.status).toBe(cleanupFails ? 500 : 400);
      expect((await response.json()).error.code).toBe(
        cleanupFails
          ? "MIGRATION_IMPORT_CLEANUP_FAILED"
          : "MIGRATION_IMPORT_REJECTED",
      );
      expect(await fixture.db.query("SELECT count(*) AS n FROM posts")).toEqual(
        [{ n: 0 }],
      );
      expect(remove).toHaveBeenCalledTimes(1);
      expect(stored.size).toBe(cleanupFails ? 1 : 0);
    },
  );

  it("requires a stable operation UUID before doing any import work", async () => {
    const response = await call(options, "not-an-operation-id");
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("INVALID_MIGRATION_IMPORT");
    expect(upload).not.toHaveBeenCalled();
  });
});
