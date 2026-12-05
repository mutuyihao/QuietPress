import { afterEach, describe, expect, it, vi } from "vitest";
import { createServiceDataClient } from "@/lib/db/service";
import { callMcpTool, type McpHandlerContext } from "@/lib/mcp/tools";
import { migrationOperationId } from "@/lib/migration/operation-id";

vi.mock("@/lib/blog/revalidation", () => ({ revalidateAllContent: vi.fn() }));
describe("MCP Supabase migration import", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  it("requires the migration scope and supplies the authenticated owner to the dedicated RPC", async () => {
    const url = "https://test.supabase.co",
      userId = "26c6903c-f5be-4861-b5cc-eefabc222baa";
    vi.stubEnv(
      "QUIETPRESS_INSTALLATION",
      JSON.stringify({
        provider: "supabase",
        url,
        anonKey: "test-public",
        serviceKey: "test-service",
        ipHashSecret: "test",
      }),
    );
    const requests: { path: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input, init);
        const body = await req.json();
        const path = new URL(req.url).pathname;
        requests.push({
          path,
          body,
        });
        if (path.endsWith("/quietpress_import_receipt"))
          return Response.json(null);
        return Response.json({
          operationId: body.operation_id,
          attemptId: body.attempt_id,
          replayed: false,
          result: {
            database: { posts_created: 0, tags_created: 0 },
            media: body.media_result,
          },
        });
      },
    );
    const context: McpHandlerContext = {
      access: {
        userId,
        clientId: "client",
        clientName: "test",
        tokenId: "token",
        scopes: ["migration:read"],
        resource: "https://example.test/api/mcp",
      },
      blog: { supabase: createServiceDataClient(userId), userId },
    };
    const args = {
      confirm: true,
      idempotency_key: "import-contract",
      options: { importMedia: false, importSettings: false },
      package: {
        meta: {
          app: "quietpress",
          version: 1,
          exported_at: new Date().toISOString(),
          source_url: null,
          counts: { posts: 0, tags: 0, media: 0 },
        },
        settings: null,
        posts: [],
        tags: [],
        media: [],
      },
    };
    await expect(
      callMcpTool(context, "blog.import_package", args),
    ).rejects.toThrow();
    expect(requests).toHaveLength(0);
    context.access.scopes = ["migration:write"];
    await callMcpTool(context, "blog.import_package", args);
    expect(requests).toMatchObject([
      {
        path: "/rest/v1/rpc/quietpress_import_receipt",
        body: {
          editor_id: userId,
          operation_id: migrationOperationId(userId, args.idempotency_key),
        },
      },
      {
        path: "/rest/v1/rpc/quietpress_import_v2",
        body: {
          editor_id: userId,
          operation_id: migrationOperationId(userId, args.idempotency_key),
          payload: args.package,
          import_settings: false,
        },
      },
    ]);
  });
});
