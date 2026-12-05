import { createClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  currentRequestContext,
  observeDataClient,
  observeExecutor,
  observeStorageProvider,
  requestOperationMetrics,
  withRequestObservation,
} from "@/lib/observability";
import {
  apiError,
  apiInternalError,
  apiOk,
  withApiRoute,
} from "@/lib/api-response";
import type { DataClient } from "@/lib/db/data-client";
import type { StorageProvider } from "@/lib/storage/types";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("request operation observations", () => {
  it("keeps independent select and update labels when a PostgREST table builder is reused", async () => {
    const methods: string[] = [];
    const client = createClient("https://db.example.test", "fixture-key", {
      auth: { persistSession: false },
      global: {
        fetch: async (input, init) => {
          methods.push(new Request(input, init).method);
          return Response.json([{ id: "post" }]);
        },
      },
    });
    await withRequestObservation("test.branches", "branches", async () => {
      const table = observeDataClient(client).from("posts");
      const read = table.select("id");
      const write = table.update({ title: "Changed" }).eq("id", "post");
      await read;
      await write;
      expect(methods).toEqual(["GET", "PATCH"]);
      expect(requestOperationMetrics()?.details).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            operation: "select",
            table: "posts",
            count: 1,
          }),
          expect.objectContaining({
            operation: "update",
            table: "posts",
            count: 1,
          }),
        ]),
      );
    });
  });
  it("preserves real PostgREST chains and counts each execution without exposing parameters", async () => {
    const calls: Request[] = [];
    const secret = "body-and-token-must-not-enter-metrics";
    const client = createClient("https://db.example.test", "fixture-key", {
      auth: { persistSession: false },
      global: {
        fetch: async (input, init) => {
          calls.push(new Request(input, init));
          return Response.json([{ id: "post" }]);
        },
      },
    });
    expect(observeDataClient(client)).toBe(client);
    await withRequestObservation("test.chain", "chain", async () => {
      const observed = observeDataClient(client);
      expect(observeDataClient(observed)).toBe(observed);
      const query = observed
        .from("posts")
        .update({ content_markdown: secret })
        .eq("id", "post")
        .select("id");
      expect((await query).data).toEqual([{ id: "post" }]);
      expect((await query).data).toEqual([{ id: "post" }]);
      const rpc = await observed
        .rpc("private_function_name", { token: secret })
        .select("id")
        .maybeSingle();
      expect(rpc.data).toEqual({ id: "post" });
      const metrics = requestOperationMetrics()!;
      expect(metrics.database).toMatchObject({ count: 3, failed: 0 });
      expect(metrics.details).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "database",
            operation: "update",
            table: "posts",
            count: 2,
          }),
          expect.objectContaining({
            kind: "database",
            operation: "rpc",
            count: 1,
          }),
        ]),
      );
      expect(JSON.stringify(metrics)).not.toMatch(
        /body-and-token|private_function_name|content_markdown|fixture-key/,
      );
    });
    expect(calls.map((request) => request.method)).toEqual([
      "PATCH",
      "PATCH",
      "POST",
    ]);
    expect(await calls[0].json()).toEqual({ content_markdown: secret });
    expect(currentRequestContext()).toBeUndefined();
  });

  it("records rejected and resolved-error queries while preserving their original failures", async () => {
    const client = createClient("https://db.example.test", "fixture-key", {
      auth: { persistSession: false },
      global: {
        fetch: async () =>
          Response.json(
            { code: "XX000", message: "Database unavailable" },
            { status: 500 },
          ),
      },
    });
    await withRequestObservation("test.failure", "failure", async () => {
      const observed = observeDataClient(client);
      await expect(
        observed.from("posts").select("id").throwOnError(),
      ).rejects.toMatchObject({ code: "XX000" });
      expect((await observed.from("posts").select("id")).error?.code).toBe(
        "XX000",
      );
      expect(requestOperationMetrics()?.database).toMatchObject({
        count: 2,
        failed: 2,
      });
    });
  });

  it("preserves storage private fields and counts a high-level storage call once", async () => {
    class Store {
      readonly name = "fixture";
      #files = new Map<string, Buffer>();
      validate() {
        return null;
      }
      getPublicUrl(path: string) {
        return "https://media.example/" + path;
      }
      async upload(buffer: Buffer, filename: string) {
        this.#files.set(filename, buffer);
        return { path: filename, url: this.getPublicUrl(filename) };
      }
      async listFiles() {
        return [...this.#files].map(([path, data]) => ({
          path,
          url: this.getPublicUrl(path),
          name: path,
          size: data.length,
          contentType: "image/png",
          lastModified: null,
        }));
      }
      async getUsage() {
        return {
          usedBytes: (await this.listFiles()).reduce(
            (sum, file) => sum + file.size,
            0,
          ),
          objectCount: this.#files.size,
        };
      }
      async delete() {
        throw new Error("Storage unavailable");
      }
    }
    const store: StorageProvider = new Store();
    expect(observeStorageProvider(store)).toBe(store);
    await withRequestObservation("test.storage", "storage", async () => {
      const observed = observeStorageProvider(store);
      await observed.upload(
        Buffer.from("secret body"),
        "private/path.png",
        "image/png",
      );
      expect(await observed.getUsage!()).toMatchObject({ objectCount: 1 });
      await expect(observed.delete("private/path.png")).rejects.toThrow(
        "Storage unavailable",
      );
      expect(requestOperationMetrics()?.storage).toMatchObject({
        count: 3,
        failed: 1,
      });
      expect(JSON.stringify(requestOperationMetrics())).not.toMatch(
        /private\/path|secret body|media\.example/,
      );
    });
  });

  it("keeps concurrent request contexts separate for eager RPC promises and raw executors", async () => {
    let releaseA!: () => void, releaseB!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const secondGate = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    const client = {
      from: vi.fn(),
      rpc: async (_name: string, args: { gate: Promise<void> }) => {
        await args.gate;
        return { data: [], error: null };
      },
    } as unknown as DataClient;
    const first = withRequestObservation("route.a", "a", async () => {
      const observed = observeDataClient(client);
      await observed.rpc("query", { gate: firstGate });
      const raw = observeExecutor({
        query: async () => [],
        batch: async () => [],
      });
      await raw.query("SELECT secret FROM confidential WHERE token=?", [
        "private-token",
      ]);
      return {
        context: currentRequestContext(),
        metrics: requestOperationMetrics(),
      };
    });
    const second = withRequestObservation("route.b", "b", async () => {
      await observeDataClient(client).rpc("query", { gate: secondGate });
      return {
        context: currentRequestContext(),
        metrics: requestOperationMetrics(),
      };
    });
    releaseB();
    const b = await second;
    releaseA();
    const a = await first;
    expect(a).toMatchObject({
      context: { requestId: "a", route: "route.a" },
      metrics: { database: { count: 2 } },
    });
    expect(b).toMatchObject({
      context: { requestId: "b", route: "route.b" },
      metrics: { database: { count: 1 } },
    });
    expect(JSON.stringify(a.metrics)).not.toMatch(
      /SELECT|secret|private-token|confidential/,
    );
  });
});

describe("API request logging policy", () => {
  it("samples fast success with explicit capture probability and preserves production info output", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("QUIETPRESS_LOG_SAMPLE_RATE", "1");
    vi.stubEnv("QUIETPRESS_SLOW_REQUEST_MS", "100000");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const route = withApiRoute("test.success", async () =>
      apiOk({ saved: true }),
    );
    const response = await route(
      new Request("https://example.test/api", {
        headers: { "x-request-id": "stable-id" },
      }),
      undefined,
    );
    expect(response.headers.get("x-request-id")).toBe("stable-id");
    expect(JSON.parse(info.mock.calls[0][0] as string)).toMatchObject({
      level: "info",
      msg: "api request completed",
      route: "test.success",
      requestId: "stable-id",
      status: 200,
      captureReason: "sampled",
      sampleRate: 1,
      slow: false,
    });
  });

  it("logs all slow requests and client failures even when fast success sampling is disabled", async () => {
    vi.stubEnv("QUIETPRESS_LOG_SAMPLE_RATE", "0");
    vi.stubEnv("QUIETPRESS_SLOW_REQUEST_MS", "100000");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const success = withApiRoute("test.success", async () => apiOk({}));
    await success(new Request("https://example.test/api"), undefined);
    expect(info).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    vi.stubEnv("QUIETPRESS_SLOW_REQUEST_MS", "0");
    await success(new Request("https://example.test/api"), undefined);
    expect(JSON.parse(warn.mock.calls[0][0] as string)).toMatchObject({
      captureReason: "slow",
      sampleRate: 1,
      level: "warn",
    });
    const invalid = withApiRoute("test.invalid", async () =>
      apiError("INVALID", "Invalid", 400),
    );
    await invalid(new Request("https://example.test/api"), undefined);
    expect(JSON.parse(warn.mock.calls[1][0] as string)).toMatchObject({
      status: 400,
      captureReason: "client_error",
      sampleRate: 1,
    });
  });

  it.each(["x".repeat(129), "bad/request id"])(
    "bounds incoming request IDs and unifies direct internal errors (%s)",
    async (incoming) => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const route = withApiRoute("test.internal", async () =>
        apiInternalError("FAILED", new Error("internal detail")),
      );
      const response = await route(
        new Request("https://example.test/api", {
          headers: { "x-request-id": incoming },
        }),
        undefined,
      );
      const requestId = response.headers.get("x-request-id");
      expect(requestId).toMatch(/^[a-f0-9-]{36}$/);
      expect((await response.json()).error.message).toContain(
        `ref: ${requestId}`,
      );
      const lines = error.mock.calls.map((call) =>
        JSON.parse(call[0] as string),
      );
      expect(lines.every((line) => line.requestId === requestId)).toBe(true);
      expect(lines.at(-1)).toMatchObject({
        status: 500,
        captureReason: "server_error",
        sampleRate: 1,
      });
    },
  );

  it("emits complete metrics on the uncaught-exception path", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const route = withApiRoute("test.throws", async () => {
      const client = observeDataClient({
        from: vi.fn(),
        rpc: async () => {
          throw new Error("database failure");
        },
      } as unknown as DataClient);
      await client.rpc("not_logged", { token: "secret_argument" });
      return apiOk({});
    });
    expect(
      (await route(new Request("https://example.test/api"), undefined)).status,
    ).toBe(500);
    const completed = errors.mock.calls
      .map((call) => JSON.parse(call[0] as string))
      .find((line) => line.msg === "api request completed");
    expect(completed.operationMetrics.database).toMatchObject({
      count: 1,
      failed: 1,
    });
    expect(completed.durationMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(completed)).not.toMatch(/not_logged|secret_argument/);
  });
});
