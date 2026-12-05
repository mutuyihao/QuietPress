import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as health } from "@/app/api/health/route";
import * as service from "@/lib/db/service";
import { getInstallationConfig } from "@/lib/install/config";
import { getSupabaseServiceRoleKey } from "@/lib/env";
import { updateSession } from "@/lib/supabase/proxy";
import { proxy } from "@/proxy";

vi.mock("@/lib/supabase/proxy", () => ({
  updateSession: vi.fn(() => NextResponse.next()),
}));

const supabaseUrl = "https://preview.example.invalid";
const publicKey = "preview-public-key";
const request = (path: string, method = "GET") =>
  new NextRequest(new URL(path, "https://blog.example.invalid"), { method });

describe("Vercel Preview with only Supabase public credentials", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("QUIETPRESS_INSTALLATION", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", supabaseUrl);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", publicKey);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
    vi.stubEnv("SUPABASE_SECRET_KEY", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    vi.stubEnv("IP_HASH_SECRET", "preview-only-test-salt");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("uses the public configuration during a production-mode preview build", () => {
    expect(getInstallationConfig()).toMatchObject({
      provider: "supabase",
      access: "read-only",
      url: supabaseUrl,
      anonKey: publicKey,
    });
    expect(() => getSupabaseServiceRoleKey()).toThrow();
  });

  it.each([
    ["/", "GET"],
    ["/posts/example", "HEAD"],
    ["/rss.xml", "GET"],
    ["/api/search?q=sample", "GET"],
    ["/api/comments?postId=cb110ad9-0a1b-459e-90dc-234d6fbcee6c", "GET"],
  ])("serves the public read route %s (%s)", async (path, method) => {
    const response = await proxy(request(path, method));
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it.each([
    ["/", "POST"],
    ["/posts/example", "PATCH"],
    ["/api/comments", "POST"],
    ["/api/view-event", "POST"],
    ["/api/newsletter", "POST"],
    ["/api/admin/media", "DELETE"],
    ["/admin", "GET"],
    ["/admin/posts/new", "GET"],
    ["/api/admin/comments", "GET"],
    ["/auth/login", "GET"],
    ["/api/auth/login", "POST"],
    ["/install", "GET"],
    ["/api/install", "POST"],
    ["/oauth/authorize", "GET"],
    ["/api/mcp", "GET"],
    ["/api/cron/publish-scheduled", "GET"],
  ])(
    "blocks %s (%s) before session or business logic",
    async (path, method) => {
      const response = await proxy(request(path, method));
      expect(response.headers.has("x-middleware-next")).toBe(false);
      expect(response.status).toBeGreaterThanOrEqual(300);
      expect(updateSession).not.toHaveBeenCalled();
    },
  );

  it.each([
    [200, "healthy", 200],
    [403, "degraded", 503],
  ] as const)(
    "uses only a public read for the deep health probe (database HTTP %i)",
    async (databaseStatus, status, expectedStatus) => {
      const privileged = vi.spyOn(service, "createServiceDataClient");
      const calls: Request[] = [];
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          calls.push(new Request(input, init));
          return Response.json(
            databaseStatus === 200
              ? { id: "main" }
              : { message: "fixture unavailable" },
            { status: databaseStatus },
          );
        },
      );
      const response = await health(request("/api/health?deep=1"), undefined);
      expect(response.status).toBe(expectedStatus);
      expect((await response.json()).data).toMatchObject({
        access: "read-only",
        status,
      });
      expect(privileged).not.toHaveBeenCalled();
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        const url = new URL(call.url);
        expect(url.pathname).toBe("/rest/v1/site_settings");
        expect(url.searchParams.get("select")).toBe("id");
        expect(call.method).toBe("GET");
        expect(call.headers.get("apikey")).toBe(publicKey);
      }
    },
  );

  it("keeps full preview credentials on the normal write path", async () => {
    vi.stubEnv("SUPABASE_SECRET_KEY", "preview-service-key");
    expect(getSupabaseServiceRoleKey()).toBe("preview-service-key");
    const response = await proxy(request("/api/comments", "POST"));
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(updateSession).toHaveBeenCalledOnce();
  });

  it("continues to reject partial credentials in Production", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    expect(() => getInstallationConfig()).toThrow();
  });

  it("retains the installer when a preview has no database configuration", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    expect(getInstallationConfig()).toBeNull();
    const response = await proxy(request("/"));
    expect(new URL(response.headers.get("location")!).pathname).toBe(
      "/install",
    );
  });
});
