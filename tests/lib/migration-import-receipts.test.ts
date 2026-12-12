import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  importQuietPressPackage,
  MigrationImportCleanupError,
  MigrationImportRejectedError,
  MigrationImportUncertainError,
} from "@/lib/migration/import";
import type {
  MigrationImportOptions,
  QuietPressExportV1,
} from "@/lib/migration/types";

const mocks = vi.hoisted(() => ({
  storage: vi.fn(),
  fetch: vi.fn(),
  process: vi.fn(),
}));
vi.mock("@/lib/storage/active", () => ({ getActiveStorage: mocks.storage }));
vi.mock("@/lib/remote-image", () => ({ fetchRemoteImage: mocks.fetch }));
vi.mock("@/lib/image-processing", () => ({
  processImageBuffer: mocks.process,
}));

const operation = {
  operationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  editorId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
};
const otherAttempt = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const options: MigrationImportOptions = {
  importMedia: true,
  importSettings: false,
  postActions: {},
  tagActions: {},
};
const sourceUrl = "https://source.example/image.png";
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
      content_markdown: `![Image](${sourceUrl})`,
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
      url: sourceUrl,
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
type Args = Record<string, unknown>;
function receipt(args: Args, attempt = args.attempt_id) {
  return {
    operationId: args.operation_id,
    attemptId: attempt,
    replayed: false,
    result: { database: { posts_created: 1 }, media: args.media_result },
  };
}
let upload: ReturnType<typeof vi.fn>;
let remove: ReturnType<typeof vi.fn>;
beforeEach(() => {
  upload = vi.fn(
    async (
      _buffer: Buffer,
      _filename: string,
      _mime: string,
      folder: string,
    ) => ({
      path: `${folder}/asset.png`,
      url: `https://cdn.example/${folder}/asset.png`,
    }),
  );
  remove = vi.fn().mockResolvedValue(undefined);
  mocks.storage.mockResolvedValue({
    providerName: "local",
    settings: null,
    provider: { name: "local", validate: () => null, upload, delete: remove },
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
const run = (
  rpc: ReturnType<typeof vi.fn>,
  data = packageData,
  opts = options,
  identity = operation,
) => importQuietPressPackage({ rpc } as never, data, opts, undefined, identity);

describe("migration durable receipts and attempt-owned media", () => {
  it("finds and rewrites images missing from an older v1 about-page inventory", async () => {
    const rpc = vi.fn(async (name: string, args: Args) =>
      name === "quietpress_import_receipt"
        ? { data: null, error: null }
        : { data: receipt(args), error: null },
    );
    await run(
      rpc,
      {
        ...packageData,
        meta: { ...packageData.meta, counts: { posts: 0, tags: 0, media: 0 } },
        media: [],
        posts: [],
        settings: {
          site_name: "Source",
          site_description: "",
          base_url: null,
          author_name: "",
          default_og_image_url: null,
          comments_enabled: true,
          image_upload_max_size_mb: 10,
          image_compression_enabled: true,
          image_compression_quality: 80,
          image_max_width: 1920,
          image_max_height: 1920,
          social_links: {},
          about_content: "![portrait](" + sourceUrl + ")",
        },
      },
      { ...options, importSettings: true },
    );
    expect(upload).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[1][1].payload).toMatchObject({
      settings: {
        about_content:
          "![portrait](https://cdn.example/" +
          upload.mock.calls[0][3] +
          "/asset.png)",
      },
    });
  });

  it("cleans up uploaded files before a database write if the new image URL cannot round trip", async () => {
    upload.mockImplementationOnce(async (_body, _name, _type, folder) => ({
      path: folder + "/asset.png",
      url: "https://cdn.example/unbalanced).png",
    }));
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    await expect(run(rpc)).rejects.toBeInstanceOf(MigrationImportRejectedError);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(upload.mock.calls[0][3] + "/asset.png");
  });

  it.each(["error", "throw"])(
    "recovers a committed import after a lost response (%s) and skips all uploads on replay",
    async (failureMode) => {
      let saved: ReturnType<typeof receipt> | null = null;
      let hash: unknown;
      const rpc = vi.fn(async (name: string, args: Args) => {
        if (name === "quietpress_import_receipt")
          return {
            data: saved ? { ...saved, replayed: true } : null,
            error: null,
          };
        hash = args.request_hash;
        saved = receipt(args);
        if (failureMode === "throw")
          throw new Error("Response lost after commit");
        return {
          data: null,
          error: {
            code: "NETWORK_ERROR",
            message: "Response lost after commit",
          },
        };
      });
      const first = await run(rpc);
      const replay = await run(rpc);
      expect(first).toMatchObject({
        operationId: operation.operationId,
        replayed: true,
        database: { posts_created: 1 },
      });
      expect(replay).toEqual(first);
      expect(hash).toMatch(/^[a-f0-9]{64}$/);
      expect(upload).toHaveBeenCalledTimes(1);
      expect(remove).not.toHaveBeenCalled();
      expect(upload.mock.calls[0][3]).toBe(
        `migration/${operation.operationId}/${first.attemptId}`,
      );
    },
  );

  it.each(["lookup failure", "no visible receipt"])(
    "keeps uploads when commit state is unknown: %s",
    async (lookupState) => {
      let lookups = 0;
      const rpc = vi.fn(async (name: string) => {
        if (name === "quietpress_import_receipt") {
          if (++lookups === 1 || lookupState === "no visible receipt")
            return { data: null, error: null };
          throw new Error("Receipt database unavailable");
        }
        throw new Error("Request timed out while commit may still be running");
      });
      await expect(run(rpc)).rejects.toBeInstanceOf(
        MigrationImportUncertainError,
      );
      expect(remove).not.toHaveBeenCalled();
      expect(upload).toHaveBeenCalledTimes(1);
    },
  );

  it("cleans only this attempt after a confirmed SQL rollback", async () => {
    const rpc = vi.fn(async (name: string) =>
      name === "quietpress_import_receipt"
        ? { data: null, error: null }
        : {
            data: null,
            error: {
              code: "23503",
              message: "Constraint rejected the transaction",
            },
          },
    );
    await expect(run(rpc)).rejects.toBeInstanceOf(MigrationImportRejectedError);
    expect(remove.mock.calls).toEqual([
      [`${upload.mock.calls[0][3]}/asset.png`],
    ]);
  });

  it("returns another attempt's committed result and only removes the losing attempt's files", async () => {
    let winner: ReturnType<typeof receipt> | null = null;
    const winnerMedia = {
      uploaded: [
        {
          originalUrl: sourceUrl,
          importedUrl: "https://cdn.example/winner.png",
          path: `migration/${operation.operationId}/${otherAttempt}/winner.png`,
        },
      ],
      failed: [],
      skipped: [],
    };
    const rpc = vi.fn(async (name: string, args: Args) => {
      if (name === "quietpress_import_receipt")
        return {
          data: winner ? { ...winner, replayed: true } : null,
          error: null,
        };
      winner = receipt({ ...args, media_result: winnerMedia }, otherAttempt);
      return {
        data: null,
        error: { code: "23505", message: "Another attempt committed" },
      };
    });
    const result = await run(rpc);
    expect(result).toMatchObject({
      attemptId: otherAttempt,
      media: winnerMedia,
      replayed: true,
    });
    expect(remove.mock.calls).toEqual([
      [`${upload.mock.calls[0][3]}/asset.png`],
    ]);
    expect(remove).not.toHaveBeenCalledWith(winnerMedia.uploaded[0].path);
  });

  it("reports failed compensation with the known committed result instead of swallowing it", async () => {
    remove.mockRejectedValue(new Error("Object storage unavailable"));
    const winnerMedia = { uploaded: [], failed: [], skipped: [] };
    const rpc = vi.fn(async (name: string, args: Args) =>
      name === "quietpress_import_receipt"
        ? { data: null, error: null }
        : {
            data: {
              ...receipt({ ...args, media_result: winnerMedia }, otherAttempt),
              replayed: true,
            },
            error: null,
          },
    );
    const error = await run(rpc).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(MigrationImportCleanupError);
    expect(error).toMatchObject({
      code: "MIGRATION_IMPORT_CLEANUP_FAILED",
      provider: "local",
      failedPaths: [`${upload.mock.calls[0][3]}/asset.png`],
      committedResult: { attemptId: otherAttempt, media: winnerMedia },
    });
  });

  it("rejects an operation ID reused for changed input before uploading more files", async () => {
    let saved: ReturnType<typeof receipt> | null = null;
    let savedHash: unknown;
    const rpc = vi.fn(async (name: string, args: Args) => {
      if (name === "quietpress_import_receipt")
        return {
          data:
            saved && args.request_hash !== savedHash
              ? { code: "IMPORT_REQUEST_REUSED" }
              : saved,
          error: null,
        };
      savedHash = args.request_hash;
      saved = receipt(args);
      return { data: saved, error: null };
    });
    await run(rpc);
    await expect(
      run(rpc, packageData, { ...options, importSettings: true }),
    ).rejects.toMatchObject({ code: "IMPORT_REQUEST_REUSED" });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
  });

  it("hashes original input with sorted object keys and meaningful array order, excluding remapped URLs", async () => {
    const writes: Args[] = [];
    const rpc = vi.fn(async (name: string, args: Args) => {
      if (name === "quietpress_import_receipt")
        return { data: null, error: null };
      writes.push(args);
      return { data: receipt(args), error: null };
    });
    const withTags = {
      ...packageData,
      tags: [
        { name: "A", slug: "a", created_at: null },
        { name: "B", slug: "b", created_at: null },
      ],
    };
    await run(rpc, withTags, {
      ...options,
      postActions: { z: "skip", a: "overwrite" },
    });
    await run(
      rpc,
      withTags,
      {
        tagActions: {},
        postActions: { a: "overwrite", z: "skip" },
        importSettings: false,
        importMedia: true,
      },
      { ...operation, operationId: operation.operationId.toUpperCase() },
    );
    await run(
      rpc,
      { ...withTags, tags: [...withTags.tags].reverse() },
      { ...options, postActions: { z: "skip", a: "overwrite" } },
    );
    expect(writes[0].request_hash).toBe(writes[1].request_hash);
    expect(writes[0].request_hash).not.toBe(writes[2].request_hash);
    expect(writes[0].payload).not.toEqual(writes[1].payload);
    expect(writes[1].operation_id).toBe(operation.operationId);
  });
});
