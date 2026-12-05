import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/mcp/route";
import { PostWriteError } from "@/lib/post-write";

const mocks = vi.hoisted(() => ({
  handler: vi.fn(),
  audit: vi.fn(),
  log: vi.fn(),
}));
vi.mock("@/lib/mcp/tools", async (original) => ({
  ...(await original<typeof import("@/lib/mcp/tools")>()),
  callMcpTool: mocks.handler,
}));
vi.mock("@/lib/mcp/store", () => ({
  getMcpEnabled: vi.fn(async () => true),
  insertMcpAuditLog: mocks.audit,
  validateMcpAccessToken: vi.fn(async () => ({
    tokenId: "token",
    userId: "owner",
    clientId: "client",
    clientName: "fixture",
    scopes: ["posts:write"],
    resource: "https://blog.example/api/mcp",
  })),
}));
vi.mock("@/lib/mcp/oauth", () => ({
  getMcpResourceUrl: (origin: string) => `${origin}/api/mcp`,
}));
vi.mock("@/lib/db/service", () => ({ createServiceDataClient: () => ({}) }));
vi.mock("@/lib/storage/factory", () => ({ getMcpStorageProvider: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimitForRequest: vi.fn(async () => ({ allowed: true })),
  checkRateLimitIdentifier: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@/lib/privacy", () => ({
  getClientAddress: () => "fixture",
  hashSensitiveValue: () => "hash",
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: mocks.log, info: vi.fn(), warn: vi.fn() },
}));

const call = () =>
  POST(
    new NextRequest("https://blog.example/api/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer fixture",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "blog.update_post",
          arguments: {
            id: "11111111-1111-4111-8111-111111111111",
            request_id: "22222222-2222-4222-8222-222222222222",
            expected_version: "33333333-3333-4333-8333-333333333333",
            content_markdown: "Updated body",
          },
        },
      }),
    }),
    undefined,
  );

describe("MCP audit failure isolation", () => {
  beforeEach(() => {
    mocks.handler.mockReset();
    mocks.audit
      .mockReset()
      .mockRejectedValue(new Error("Audit database unavailable"));
  });
  it("keeps a committed save receipt when audit persistence fails", async () => {
    const receipt = {
      id: "post",
      slug: "post",
      content_version: "saved-version",
      replayed: false,
    };
    mocks.handler.mockResolvedValue(receipt);
    const response = await call();
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.error).toBeUndefined();
    expect(JSON.parse(body.result.content[0].text)).toEqual(receipt);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit.mock.calls[0][1].status).toBe("success");
    expect(mocks.log).toHaveBeenCalledWith(
      "mcp audit persistence failed",
      expect.objectContaining({ requestId: expect.any(String) }),
    );
  });
  it("keeps POST_CONFLICT and its recovery code when failure auditing also fails", async () => {
    mocks.handler.mockRejectedValue(new PostWriteError("POST_CONFLICT"));
    const body = await (await call()).json();
    expect(body.result).toBeUndefined();
    expect(body.error).toMatchObject({
      code: -32009,
      data: { code: "POST_CONFLICT" },
    });
    expect(body.error.message).not.toContain("Audit database");
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit.mock.calls[0][1].status).toBe("error");
  });
});
