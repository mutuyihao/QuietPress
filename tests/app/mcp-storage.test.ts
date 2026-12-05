import { NextRequest } from "next/server";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/mcp/route";
import { createServiceDataClient } from "@/lib/db/service";
import { createD1DataClient } from "@/lib/db/d1/client";
import { provisionSqlOwner } from "@/lib/auth/owner";
import { createMcpClient, issueMcpToken } from "@/lib/mcp/store";
import type { McpScope } from "@/lib/mcp/scopes";
import { createClient as createSessionClient } from "@/lib/supabase/server";
import { getStorageProvider } from "@/lib/storage/factory";
import { openTestD1 } from "../helpers/d1";
import { fetchRemoteImage } from "@/lib/remote-image";

vi.mock("@/lib/db/service", () => ({ createServiceDataClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/remote-image", () => ({ fetchRemoteImage: vi.fn() }));

describe("MCP media on Supabase Storage", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  it("uses server credentials only for an authenticated, authorized MCP media operation", async () => {
    const fixture = await openTestD1();
    try {
      const service = createD1DataClient(fixture.db, "service");
      vi.mocked(createServiceDataClient).mockReturnValue(service);
      const url = "https://storage.example.test";
      const serviceKey = "test-service-key";
      vi.stubEnv(
        "QUIETPRESS_INSTALLATION",
        JSON.stringify({
          provider: "supabase",
          url,
          anonKey: "test-anon",
          serviceKey,
          ipHashSecret: "test",
        }),
      );
      await fixture.db.query(
        "UPDATE site_settings SET storage_provider='supabase', mcp_enabled=1 WHERE id='main'",
      );
      const userId = await provisionSqlOwner(
        fixture.db,
        "owner@example.test",
        "a-local-password",
      );
      const resource = "https://blog.example.test/api/mcp";
      const client = await createMcpClient(service, {
        name: "test app",
        createdBy: userId,
        redirectUris: ["https://client.example.test/callback"],
        scopes: ["posts:read", "media:write"],
      });
      const token = async (scopes: McpScope[]) =>
        (
          await issueMcpToken(service, {
            clientId: client.client_id,
            userId,
            scopes,
            resource,
          })
        ).accessToken;
      const inputUrl = "https://images.example.test/cover.png";
      const png = await sharp({
        create: { width: 16, height: 16, channels: 3, background: "white" },
      })
        .png()
        .toBuffer();
      let uploads = 0;
      vi.mocked(fetchRemoteImage).mockResolvedValue({
        buffer: png,
        contentType: "image/png",
      });
      const fetchMedia = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          expect(request.url).toMatch(
            /^https:\/\/storage\.example\.test\/storage\/v1\/object\/blog-images\/mcp\//,
          );
          expect(request.headers.get("apikey")).toBe(serviceKey);
          expect(request.headers.get("authorization")).toBe(
            "Bearer " + serviceKey,
          );
          uploads++;
          return Response.json({ Key: "blog-images/mcp/test", Id: "fixture" });
        },
      );
      vi.stubGlobal("fetch", fetchMedia);
      const upload = (accessToken?: string) =>
        POST(
          new NextRequest(resource, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(accessToken
                ? { authorization: "Bearer " + accessToken }
                : {}),
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              method: "tools/call",
              id: 1,
              params: {
                name: "blog.upload_media_from_url",
                arguments: { url: inputUrl },
              },
            }),
          }),
          undefined,
        );
      expect((await upload()).status).toBe(401);
      const denied = await upload(await token(["posts:read"]));
      expect((await denied.json()).error).toBeDefined();
      expect(fetchMedia).not.toHaveBeenCalled();
      expect(fetchRemoteImage).not.toHaveBeenCalled();
      const allowed = await upload(await token(["media:write"]));
      const result = await allowed.json();
      expect(result.error).toBeUndefined();
      expect(JSON.parse(result.result.content[0].text)).toMatchObject({
        provider: "supabase",
        originalUrl: inputUrl,
      });
      expect(uploads).toBe(1);
      expect(fetchRemoteImage).toHaveBeenCalledWith(inputUrl, 10 * 1024 * 1024);
      expect(createSessionClient).not.toHaveBeenCalled();
      // Regular browser/admin callers still resolve the request's own session.
      await getStorageProvider("supabase");
      expect(createSessionClient).toHaveBeenCalledOnce();
      expect(uploads).toBe(1);
    } finally {
      fixture.sqlite.close();
    }
  });
});
