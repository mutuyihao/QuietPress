import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/mcp/route";
import { createServiceDataClient } from "@/lib/db/service";
import { createD1DataClient } from "@/lib/db/d1/client";
import { provisionSqlOwner } from "@/lib/auth/owner";
import { createMcpClient, issueMcpToken } from "@/lib/mcp/store";
import { migrationOperationId } from "@/lib/migration/operation-id";
import { openTestD1 } from "../helpers/d1";

vi.mock("@/lib/db/service", () => ({ createServiceDataClient: vi.fn() }));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const resource = "https://mcp-fixture.example/api/mcp";
let fixture: Awaited<ReturnType<typeof openTestD1>>;
let owner: string;
let accessToken: string;
let rpcId = 0;
beforeEach(async () => {
  fixture = await openTestD1();
  vi.stubEnv("IP_HASH_SECRET", "isolated-mcp-route-fixture");
  owner = await provisionSqlOwner(
    fixture.db,
    "mcp@example.invalid",
    "mcp-route-fixture-password",
  );
  await fixture.db.query(
    "UPDATE site_settings SET mcp_enabled=1 WHERE id='main'",
  );
  const service = createD1DataClient(fixture.db, "service");
  vi.mocked(createServiceDataClient).mockImplementation((actorId) =>
    createD1DataClient(fixture.db, "service", actorId),
  );
  const scopes = ["posts:read", "posts:write", "migration:write"] as const;
  const client = await createMcpClient(service, {
    name: "Protocol regression",
    createdBy: owner,
    redirectUris: ["https://client.example/callback"],
    scopes: [...scopes],
  });
  accessToken = (
    await issueMcpToken(service, {
      clientId: client.client_id,
      userId: owner,
      scopes: [...scopes],
      resource,
    })
  ).accessToken;
});
afterEach(() => {
  fixture.sqlite.close();
  vi.unstubAllEnvs();
});

async function call(name: string, args: Record<string, unknown>) {
  const response = await POST(
    new NextRequest(resource, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
        "X-Forwarded-For": "198.18.0.1",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++rpcId,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
    undefined,
  );
  expect(response.status).toBe(200);
  return response.json();
}
function value(response: {
  error?: unknown;
  result?: { content: { text: string }[] };
}) {
  expect(response.error).toBeUndefined();
  return JSON.parse(response.result!.content[0].text);
}
const draftArgs = () => ({
  request_id: randomUUID(),
  title: "Protocol draft",
  content_markdown: "Initial body",
});
const importPackage = (slug = "imported") => ({
  meta: {
    app: "quietpress",
    version: 1,
    exported_at: "2026-12-05T00:00:00Z",
    source_url: null,
    counts: { posts: 1, tags: 0, media: 0 },
  },
  settings: null,
  tags: [],
  media: [],
  posts: [
    {
      title: "Imported copy",
      slug,
      excerpt: null,
      content_markdown: "Imported body",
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
});

describe("MCP write parameters through authenticated JSON-RPC", () => {
  it("rejects old callers with tool-specific guidance and safe field reasons before writing", async () => {
    const missingCreate = await call("blog.create_post_draft", {
      title: "Old client",
      content_markdown: "Private draft body",
    });
    expect(missingCreate.error).toMatchObject({
      code: -32602,
      data: {
        tool: "blog.create_post_draft",
        fields: ["request_id"],
        issues: [
          {
            field: "request_id",
            code: "invalid_type",
            message: "Required argument.",
          },
        ],
      },
    });
    expect(missingCreate.error.message).toContain(
      "caller-generated UUID request_id",
    );
    expect(JSON.stringify(missingCreate)).not.toContain("Private draft body");
    const invalidId = await call("blog.create_post_draft", {
      ...draftArgs(),
      request_id: "secret-value-that-must-not-be-echoed",
    });
    expect(invalidId.error.data.issues[0]).toMatchObject({
      field: "request_id",
      message: "Must be a UUID.",
    });
    expect(JSON.stringify(invalidId)).not.toContain(
      "secret-value-that-must-not-be-echoed",
    );
    const missingVersion = await call("blog.update_post", {
      id: randomUUID(),
      request_id: randomUUID(),
      content_markdown: "Stale content",
    });
    expect(missingVersion.error).toMatchObject({
      code: -32602,
      data: { tool: "blog.update_post", fields: ["expected_version"] },
    });
    expect(missingVersion.error.message).toContain(
      "blog.get_post content_version",
    );
    const missingImportKey = await call("blog.import_package", {
      package: importPackage(),
      options: { importMedia: false, importSettings: false },
      confirm: true,
      operationId: randomUUID(),
    });
    expect(missingImportKey.error.code).toBe(-32602);
    expect(missingImportKey.error.data.fields).toContain("idempotency_key");
    expect(missingImportKey.error.message).toContain(
      "MCP uses idempotency_key",
    );
    expect(await fixture.db.query("SELECT count(*) AS n FROM posts")).toEqual([
      { n: 0 },
    ]);
    expect(
      await fixture.db.query("SELECT count(*) AS n FROM post_write_operations"),
    ).toEqual([{ n: 0 }]);
  });

  it("returns durable receipts and preserves conflict codes without replacing the caller's version", async () => {
    const created = value(await call("blog.create_post_draft", draftArgs()));
    const loaded = value(await call("blog.get_post", { id: created.id }));
    expect(loaded.content_version).toBe(created.content_version);
    const update = {
      id: loaded.id,
      request_id: randomUUID(),
      expected_version: loaded.content_version,
      content_markdown: "Winning edit",
    };
    const saved = value(await call("blog.update_post", update));
    expect(saved.replayed).toBe(false);
    expect(value(await call("blog.update_post", update))).toEqual({
      ...saved,
      replayed: true,
    });
    const stale = await call("blog.update_post", {
      ...update,
      request_id: randomUUID(),
      content_markdown: "Stale overwrite",
    });
    expect(stale.error).toMatchObject({
      code: -32009,
      data: { code: "POST_CONFLICT" },
    });
    const reused = await call("blog.update_post", {
      ...update,
      content_markdown: "Changed retry",
    });
    expect(reused.error).toMatchObject({
      code: -32009,
      data: { code: "REQUEST_ID_REUSED" },
    });
    expect(
      value(await call("blog.get_post", { id: created.id })).content_markdown,
    ).toBe("Winning edit");
    expect(
      await fixture.db.query("SELECT count(*) AS n FROM post_revisions"),
    ).toEqual([{ n: 2 }]);
  });

  it("recovers a write whose committed result was lost using the original request ID", async () => {
    const command = draftArgs();
    let loseResponse = true;
    vi.mocked(createServiceDataClient).mockImplementation((actorId) => {
      const service = createD1DataClient(fixture.db, "service", actorId);
      const rpc = service.rpc.bind(service);
      service.rpc = (async (name: string, args: Record<string, unknown>) => {
        const result = await rpc(name, args);
        if (
          name === "quietpress_save_post_v2" &&
          !result.error &&
          loseResponse
        ) {
          loseResponse = false;
          return {
            data: null,
            error: { code: "08006", message: "Lost result after commit" },
          };
        }
        return result;
      }) as unknown as typeof service.rpc;
      return service;
    });
    expect((await call("blog.create_post_draft", command)).error.code).toBe(
      -32000,
    );
    const receipt = value(await call("blog.create_post_draft", command));
    expect(receipt).toMatchObject({
      id: command.request_id,
      request_id: command.request_id,
      replayed: true,
    });
    expect(await fixture.db.query("SELECT count(*) AS n FROM posts")).toEqual([
      { n: 1 },
    ]);
    expect(
      await fixture.db.query("SELECT count(*) AS n FROM post_revisions"),
    ).toEqual([{ n: 1 }]);
  });

  it("uses a stable owner-scoped import operation and never repeats a duplicate import on retry", async () => {
    const created = value(await call("blog.create_post_draft", draftArgs()));
    const command = {
      package: importPackage(created.slug),
      options: {
        importMedia: false,
        importSettings: false,
        postActions: { [created.slug]: "duplicate" },
        tagActions: {},
      },
      confirm: true,
      idempotency_key: randomUUID(),
    };
    const imported = value(await call("blog.import_package", command));
    expect(imported.operationId).toBe(
      migrationOperationId(owner, command.idempotency_key),
    );
    expect(imported.database.posts_duplicated).toBe(1);
    expect(value(await call("blog.import_package", command))).toEqual({
      ...imported,
      replayed: true,
    });
    const reused = await call("blog.import_package", {
      ...command,
      options: { ...command.options, postActions: {} },
    });
    expect(reused.error).toMatchObject({
      code: -32010,
      data: { code: "IMPORT_REQUEST_REUSED" },
    });
    expect(await fixture.db.query("SELECT count(*) AS n FROM posts")).toEqual([
      { n: 2 },
    ]);
  });
});
