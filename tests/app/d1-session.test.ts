import { NextRequest } from "next/server";
import { describe, it, expect, afterEach, vi } from "vitest";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as signout } from "@/app/api/auth/signout/route";
import { updateSession } from "@/lib/supabase/proxy";
import { getD1Executor } from "@/lib/db/d1/transport";
import { OWNER_SESSION_COOKIE, provisionSqlOwner } from "@/lib/auth/owner";
import { openTestD1 } from "../helpers/d1";

vi.mock("@/lib/db/d1/transport", () => ({ getD1Executor: vi.fn() }));
const origin = "https://quietpress.test";

describe("installed D1 login routes", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("issues a browser cookie, protects both admin entry points and revokes it on signout", async () => {
    const { db, sqlite } = await openTestD1();
    try {
      vi.stubEnv(
        "QUIETPRESS_INSTALLATION",
        JSON.stringify({
          provider: "d1",
          accountId: "1".repeat(32),
          databaseId: "6c52e05f-86c5-4b26-905e-6bb50be83d59",
          apiToken: "test",
          ipHashSecret: "test",
        }),
      );
      vi.mocked(getD1Executor).mockReturnValue(db);
      const email = "owner@example.test",
        password = "one-site-password";
      await provisionSqlOwner(db, email, password);
      const adminPage = (cookie?: string) =>
        new NextRequest(origin + "/admin", {
          headers: cookie ? { cookie } : {},
        });
      const api = () => new NextRequest(origin + "/api/admin/comments");
      expect(
        (await updateSession(adminPage())).headers.get("location"),
      ).toContain("/auth/login");
      expect((await updateSession(api())).status).toBe(401);

      const result = await login(
        new NextRequest(origin + "/api/auth/login", {
          method: "POST",
          headers: { origin },
          body: new URLSearchParams({ email, password, next: "/admin" }),
        }),
        undefined,
      );
      expect(result.status).toBe(303);
      expect(result.headers.get("location")).toBe(origin + "/admin");
      const setCookie = result.headers.get("set-cookie")!;
      expect(setCookie).toContain(OWNER_SESSION_COOKIE + "=");
      expect(setCookie).toMatch(/HttpOnly/i);
      expect(setCookie).toMatch(/Secure/i);
      const cookie = setCookie.split(";")[0];
      expect(
        (await updateSession(adminPage(cookie))).headers.get(
          "x-middleware-next",
        ),
      ).toBe("1");
      const out = await signout(
        new NextRequest(origin + "/api/auth/signout", {
          method: "POST",
          headers: { origin, cookie },
        }),
        undefined,
      );
      expect(out.status).toBe(303);
      expect(
        (await updateSession(adminPage(cookie))).headers.get("location"),
      ).toContain("/auth/login");
    } finally {
      sqlite.close();
    }
  });
});
