import { Readable } from "node:stream";
import {
  S3Client,
  ListObjectsV2Command,
  GetObjectCommand,
} from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { S3Storage } from "@/lib/storage/s3";
import { SupabaseStorage } from "@/lib/storage/supabase";
import type { SupabaseClient } from "@supabase/supabase-js";

const config = {
  endpoint: "https://storage.example.test",
  region: "auto",
  accessKeyId: "test",
  secretAccessKey: "test-secret",
  bucket: "images",
  publicUrlBase: "https://cdn.example.test",
};
afterEach(() => vi.restoreAllMocks());

describe("bounded media reads", () => {
  it("fetches exactly one S3 page and resumes using the provider token", async () => {
    const send = vi
      .spyOn(S3Client.prototype, "send")
      .mockResolvedValueOnce({
        Contents: [{ Key: "posts/a.png", Size: 12 }],
        NextContinuationToken: "opaque-token",
      } as never)
      .mockResolvedValueOnce({
        Contents: [{ Key: "posts/b.png", Size: 14 }],
      } as never);
    const storage = new S3Storage(config, "r2");
    const first = await storage.listFilesPage({ limit: 24, kind: "image" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBeInstanceOf(ListObjectsV2Command);
    expect(send.mock.calls[0][0].input).toMatchObject({
      Bucket: "images",
      MaxKeys: 24,
    });
    expect(first.files.map((file) => file.path)).toEqual(["posts/a.png"]);
    expect(first.nextCursor).toBeTruthy();
    const second = await storage.listFilesPage({
      limit: 24,
      kind: "image",
      cursor: first.nextCursor!,
    });
    expect(send.mock.calls[1][0].input).toMatchObject({
      ContinuationToken: "opaque-token",
      MaxKeys: 24,
    });
    expect(second.files.map((file) => file.path)).toEqual(["posts/b.png"]);
    expect(second.nextCursor).toBeNull();
  });

  it("preserves a search continuation even when the current S3 page has no match", async () => {
    const send = vi.spyOn(S3Client.prototype, "send").mockResolvedValue({
      Contents: [{ Key: "posts/unrelated.png", Size: 12 }],
      NextContinuationToken: "more",
    } as never);
    const storage = new S3Storage(config);
    const page = await storage.listFilesPage({
      limit: 12,
      query: "cover",
      kind: "image",
    });
    expect(page.files).toEqual([]);
    expect(page.nextCursor).toBeTruthy();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("traverses Supabase folders across bounded pages without losing sibling folders", async () => {
    const list = vi.fn(async (prefix: string) => ({
      data:
        prefix === ""
          ? [
              { name: "one", id: null },
              { name: "two", id: null },
            ]
          : [
              {
                name: "cover.png",
                id: prefix,
                metadata: { size: 5, mimetype: "image/png" },
              },
            ],
      error: null,
    }));
    // Honor the continuation offset used when returning to a parent directory.
    list.mockImplementation(
      async (prefix: string, options?: { offset?: number }) => ({
        data: (prefix === ""
          ? [
              { name: "one", id: null },
              { name: "two", id: null },
            ]
          : [
              {
                name: "cover.png",
                id: prefix,
                metadata: { size: 5, mimetype: "image/png" },
              },
            ]
        ).slice(options?.offset ?? 0),
        error: null,
      }),
    );
    const from = () => ({
      list,
      getPublicUrl: (path: string) => ({
        data: { publicUrl: `https://cdn.test/${path}` },
      }),
    });
    const storage = new SupabaseStorage({
      storage: { from },
    } as unknown as SupabaseClient);
    const paths: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const previousCalls = list.mock.calls.length;
      const result = await storage.listFilesPage({
        limit: 24,
        cursor,
        kind: "image",
      });
      expect(list.mock.calls.length - previousCalls).toBeLessThanOrEqual(4);
      paths.push(...result.files.map((file) => file.path));
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }
    expect(paths).toEqual(["one/cover.png", "two/cover.png"]);
  });

  it("stops an S3 backup read at the byte limit and accepts exact-size files", async () => {
    const oversized = Readable.from([
      Buffer.alloc(4),
      Buffer.alloc(4),
      Buffer.alloc(100),
    ]);
    const send = vi
      .spyOn(S3Client.prototype, "send")
      .mockResolvedValueOnce({ Body: oversized } as never)
      .mockResolvedValueOnce({
        Body: Readable.from([Buffer.from("test")]),
        ContentLength: 4,
      } as never);
    const storage = new S3Storage(config);
    await expect(storage.readFile("posts/a.png", 5)).rejects.toThrow(
      /limit|限额|大小/i,
    );
    expect(oversized.destroyed).toBe(true);
    expect(await storage.readFile("posts/a.png", 4)).toEqual(
      Buffer.from("test"),
    );
    expect(send.mock.calls[0][0]).toBeInstanceOf(GetObjectCommand);
  });

  it("cancels a Supabase download when it exceeds the backup byte limit", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(4));
      },
      cancel,
    });
    const download = vi.fn(() => ({
      asStream: async () => ({ data: stream, error: null }),
    }));
    const storage = new SupabaseStorage({
      storage: { from: () => ({ download }) },
    } as unknown as SupabaseClient);
    await expect(storage.readFile("posts/a.png", 5)).rejects.toThrow(/限额/);
    expect(cancel).toHaveBeenCalledOnce();
    await expect(storage.readFile("../a.png", 100)).rejects.toThrow(/路径/);
    expect(download).toHaveBeenCalledOnce();
  });
});
