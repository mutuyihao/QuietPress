import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { IncomingMessage, RequestOptions } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uploadBlogMediaFromUrl } from "@/lib/blog/media-service";
import { isSafeRemoteMediaUrl } from "@/lib/migration/utils";
import { importQuietPressPackage } from "@/lib/migration/import";

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  request: vi.fn(),
  storage: vi.fn(),
  process: vi.fn(),
}));
vi.mock("node:dns/promises", () => ({ lookup: mocks.lookup }));
vi.mock("node:http", () => ({ request: mocks.request }));
vi.mock("node:https", () => ({ request: mocks.request }));
vi.mock("@/lib/storage/active", () => ({ getActiveStorage: mocks.storage }));
vi.mock("@/lib/image-processing", () => ({
  processImageBuffer: mocks.process,
}));

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
type Reply = {
  status?: number;
  headers?: Record<string, string>;
  body?: () => Readable;
};
let replies: Reply[];
let uploads: ReturnType<typeof vi.fn>;
const context = { supabase: {} as never, userId: "owner" };

beforeEach(() => {
  replies = [{}];
  uploads = vi.fn().mockResolvedValue({
    url: "https://cdn.example/image.png",
    path: "image.png",
  });
  mocks.lookup.mockResolvedValue([{ address: "93.184.215.14", family: 4 }]);
  mocks.storage.mockResolvedValue({
    settings: { image_upload_max_size_mb: 1 },
    providerName: "local",
    provider: { validate: () => null, upload: uploads },
  });
  mocks.process.mockImplementation(async (buffer, contentType) => ({
    buffer,
    contentType,
    extension: "png",
  }));
  mocks.request.mockImplementation(
    (
      _url: URL,
      options: RequestOptions,
      callback: (response: IncomingMessage) => void,
    ) => {
      const reply = replies.shift() || {};
      const response = Object.assign(reply.body?.() || Readable.from([png]), {
        statusCode: reply.status || 200,
        headers: reply.headers || {},
      });
      const req = Object.assign(new EventEmitter(), {
        end() {
          queueMicrotask(() => callback(response as IncomingMessage));
        },
        destroy(error?: Error) {
          response.destroy();
          if (error) queueMicrotask(() => req.emit("error", error));
          return req;
        },
      });
      options.signal?.addEventListener(
        "abort",
        () => req.destroy(new Error("aborted")),
        { once: true },
      );
      return req;
    },
  );
  // Exercise the previous fetch-based implementation too, so the regression
  // fails on unsafe behavior rather than a missing new module or real network.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      const reply = replies.at(-1) || {};
      return new Response(
        Readable.toWeb(
          reply.body?.() || Readable.from([png]),
        ) as ReadableStream,
      );
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("safe remote image downloads", () => {
  it.each([
    "http://[::ffff:127.0.0.1]/image.png",
    "http://[::ffff:10.0.0.1]/image.png",
  ])("rejects mapped private addresses: %s", async (url) => {
    expect(isSafeRemoteMediaUrl(url)).toBe(false);
    await expect(uploadBlogMediaFromUrl(context, { url })).rejects.toThrow(
      /public|unsafe/i,
    );
    expect(uploads).not.toHaveBeenCalled();
  });

  it("checks every DNS answer before opening a connection", async () => {
    mocks.lookup.mockResolvedValue([
      { address: "93.184.215.14", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ]);
    await expect(
      uploadBlogMediaFromUrl(context, {
        url: "https://images.example/photo.png",
      }),
    ).rejects.toThrow(/public|unsafe/i);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(uploads).not.toHaveBeenCalled();
  });

  it("rejects a public URL redirecting to a private destination before connecting to it", async () => {
    replies = [
      { status: 302, headers: { location: "http://127.0.0.1/private.png" } },
      {},
    ];
    await expect(
      uploadBlogMediaFromUrl(context, {
        url: "https://images.example/photo.png",
      }),
    ).rejects.toThrow(/public|unsafe/i);
    expect(mocks.request.mock.calls).toHaveLength(1);
    expect(uploads).not.toHaveBeenCalled();
  });

  it("stops consuming a chunked response as soon as it exceeds the configured size", async () => {
    let chunks = 0;
    replies = [
      {
        body: () =>
          Readable.from(
            (async function* () {
              chunks++;
              yield png;
              for (let i = 0; i < 8; i++) {
                chunks++;
                yield Buffer.alloc(512 * 1024);
              }
            })(),
            { highWaterMark: 1 },
          ),
      },
    ];
    await expect(
      uploadBlogMediaFromUrl(context, {
        url: "https://images.example/photo.png",
      }),
    ).rejects.toThrow(/larger|size|limit/i);
    expect(chunks).toBeLessThan(8);
    expect(uploads).not.toHaveBeenCalled();
  });

  it("pins the validated DNS result for the actual request and keeps the original hostname", async () => {
    await uploadBlogMediaFromUrl(context, {
      url: "https://images.example/photo.png",
    });
    expect(mocks.lookup).toHaveBeenCalledWith("images.example", {
      all: true,
      verbatim: true,
    });
    const [url, options] = mocks.request.mock.calls[0];
    expect(url.hostname).toBe("images.example");
    const callback = vi.fn();
    options.lookup("images.example", { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, [
      { address: "93.184.215.14", family: 4 },
    ]);
    expect(fetch).not.toHaveBeenCalled();
    expect(uploads).toHaveBeenCalledOnce();
  });

  it("checks DNS again for each redirect destination", async () => {
    replies = [
      {
        status: 302,
        headers: { location: "https://other.example/private.png" },
      },
    ];
    mocks.lookup
      .mockResolvedValueOnce([{ address: "93.184.215.14", family: 4 }])
      .mockResolvedValueOnce([{ address: "192.168.1.10", family: 4 }]);
    await expect(
      uploadBlogMediaFromUrl(context, {
        url: "https://images.example/photo.png",
      }),
    ).rejects.toThrow(/public/i);
    expect(mocks.request).toHaveBeenCalledOnce();
    expect(uploads).not.toHaveBeenCalled();
  });

  it("supports bounded relative redirects to a valid public image", async () => {
    replies = [{ status: 307, headers: { location: "/final.png" } }, {}];
    await uploadBlogMediaFromUrl(context, {
      url: "https://images.example/photo.png",
    });
    expect(mocks.request.mock.calls.map(([url]) => url.href)).toEqual([
      "https://images.example/photo.png",
      "https://images.example/final.png",
    ]);
    expect(uploads).toHaveBeenCalledOnce();
  });

  it("stops a redirect loop", async () => {
    replies = Array.from({ length: 7 }, () => ({
      status: 302,
      headers: { location: "/loop" },
    }));
    await expect(
      uploadBlogMediaFromUrl(context, {
        url: "https://images.example/photo.png",
      }),
    ).rejects.toThrow(/redirect limit/i);
    expect(mocks.request).toHaveBeenCalledTimes(6);
    expect(uploads).not.toHaveBeenCalled();
  });

  it("bounds DNS resolution by the same total download timeout", async () => {
    vi.useFakeTimers();
    mocks.lookup.mockImplementation(() => new Promise(() => {}));
    const rejected = expect(
      uploadBlogMediaFromUrl(context, {
        url: "https://images.example/photo.png",
      }),
    ).rejects.toThrow(/timed out/i);
    await vi.advanceTimersByTimeAsync(15_000);
    await rejected;
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("does not mistake a normal domain starting with fc for an IPv6 private address", async () => {
    expect(isSafeRemoteMediaUrl("https://fcdn.example/photo.png")).toBe(true);
    await uploadBlogMediaFromUrl(context, {
      url: "https://fcdn.example/photo.png",
    });
    expect(uploads).toHaveBeenCalledOnce();
  });

  it("applies the same DNS protection when importing migration media", async () => {
    mocks.lookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => ({
      data:
        name === "quietpress_import_receipt"
          ? null
          : {
              operationId: args.operation_id,
              attemptId: args.attempt_id,
              replayed: false,
              result: { database: {}, media: args.media_result },
            },
      error: null,
    }));
    const result = await importQuietPressPackage(
      { rpc } as never,
      {
        meta: {
          app: "quietpress",
          version: 1,
          exported_at: "2026-01-01T00:00:00Z",
          source_url: null,
          counts: { posts: 0, tags: 0, media: 1 },
        },
        media: [
          {
            url: "https://images.example/private.png",
            source: "library",
            post_slug: null,
            path: null,
            name: null,
            size: null,
            content_type: null,
            last_modified: null,
          },
        ],
        settings: null,
        posts: [],
        tags: [],
      } as never,
      {
        importMedia: true,
        importSettings: false,
        postActions: {},
        tagActions: {},
      },
      undefined,
      {
        operationId: "11111111-1111-4111-8111-111111111111",
        editorId: "22222222-2222-4222-8222-222222222222",
      },
    );
    expect(result.media.failed).toHaveLength(1);
    expect(result.media.failed[0].error).toMatch(/public/i);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(uploads).not.toHaveBeenCalled();
  });
});
