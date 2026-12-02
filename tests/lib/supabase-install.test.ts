import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { install } from "@/lib/install/setup";
import { initializeSupabase } from "@/scripts/bootstrap-core.mjs";

const id = "bca45631-b6ce-4228-b07b-15ac593ee39a";
const other = "02378aac-a34a-4a1e-9297-17110be5ac53";
const state = vi.hoisted(() => ({
  sqlOwner: null as string | null,
  finalOwner: "",
  writes: 0,
  serviceValid: true,
  passwordValid: true,
  authId: "",
  events: [] as string[],
}));
vi.mock("postgres", () => ({
  default: () => ({
    begin: async (fn: (tx: unknown) => unknown) => {
      const tx = Object.assign(
        async (parts: TemplateStringsArray) => {
          const q = parts.join("?").trim().toLowerCase();
          if (q.includes("pg_try_advisory_xact_lock"))
            return [{ locked: true }];
          if (q.includes('as "hasprofiles"'))
            return [{ hasProfiles: !!state.sqlOwner }];
          if (q.includes('as "hasposts"')) return [{ hasPosts: false }];
          if (q.startsWith("select user_id from public.admin_profiles")) {
            const owner = state.writes ? state.finalOwner : state.sqlOwner;
            return owner ? [{ user_id: owner }] : [];
          }
          if (q.startsWith("create table")) {
            state.writes++;
            state.events.push("migration");
          }
          return [];
        },
        { unsafe: async () => [] },
      );
      return fn(tx);
    },
    end: async () => {},
  }),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: (_url: string, key: string) => ({
    auth: {
      admin: {
        listUsers: async () => {
          state.events.push("service-probe");
          return {
            error:
              state.serviceValid && key === "service"
                ? null
                : new Error("invalid"),
          };
        },
        getUserById: async () => {
          state.events.push("service-owner");
          return {
            data: { user: { id: state.authId, email: "owner@example.test" } },
            error:
              state.serviceValid && key === "service"
                ? null
                : new Error("invalid"),
          };
        },
      },
      signInWithPassword: async () => {
        state.events.push("login");
        return {
          data: { user: { id: state.authId } },
          error: state.passwordValid ? null : new Error("invalid"),
        };
      },
    },
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        update: () => query,
        single: async () => {
          state.events.push(table);
          return { error: null, data: { user_id: state.authId, id: "main" } };
        },
      };
      return query;
    },
  }),
}));
const form = {
  provider: "supabase" as const,
  url: "https://example.supabase.co",
  anonKey: "anonymous",
  serviceKey: "service",
  databaseUrl: "postgres://db.example.test/db",
  email: "owner@example.test",
  password: "test-site-password",
  siteName: "fixture",
  siteUrl: "https://blog.example.test",
  setupKey: "only-for-the-installation-fixture",
};

describe("Supabase wizard credential checks", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "quietpress-supabase-"));
    for (const name of [
      "VERCEL",
      "QUIETPRESS_CONFIG_STORE",
      "QUIETPRESS_INSTALLATION",
      "NEXT_PUBLIC_SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
      "SUPABASE_SERVICE_ROLE_KEY",
      "SUPABASE_SECRET_KEY",
    ])
      vi.stubEnv(name, "");
    vi.stubEnv("QUIETPRESS_DATA_DIR", dir);
    vi.stubEnv("QUIETPRESS_SETUP_TOKEN", form.setupKey);
    Object.assign(state, {
      sqlOwner: id,
      finalOwner: id,
      authId: id,
      writes: 0,
      serviceValid: true,
      passwordValid: true,
      events: [],
    });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });
  it.each([
    { sqlOwner: id, serviceValid: false },
    { sqlOwner: null, serviceValid: false },
    { sqlOwner: id, authId: other },
    { sqlOwner: id, passwordValid: false },
  ])(
    "rejects invalid or mismatched credentials before migrating",
    async (overrides) => {
      Object.assign(state, overrides);
      await expect(install(form)).rejects.toMatchObject({ status: 422 });
      expect(state.writes).toBe(0);
      expect(state.events).not.toContain("site_settings");
      await expect(stat(join(dir, "installation.json"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );
  it("verifies the existing owner and password before migration, then persists the checked configuration", async () => {
    await install(form);
    expect(state.events).toEqual([
      "service-owner",
      "login",
      "admin_profiles",
      "migration",
      "site_settings",
    ]);
    expect(
      JSON.parse(await readFile(join(dir, "installation.json"), "utf8"))
        .provider,
    ).toBe("supabase");
  });
  it("checks a new project's service credential upfront and requires the final SQL owner to match", async () => {
    Object.assign(state, { sqlOwner: null, finalOwner: other });
    await expect(install(form)).rejects.toMatchObject({ status: 422 });
    expect(state.events).toEqual([
      "service-probe",
      "migration",
      "service-owner",
    ]);
    await expect(stat(join(dir, "installation.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
  it("continues to upgrade an existing CLI-managed site without the owner's password", async () => {
    await initializeSupabase({ POSTGRES_URL_NON_POOLING: form.databaseUrl });
    expect(state.events).toEqual(["migration"]);
  });
});
