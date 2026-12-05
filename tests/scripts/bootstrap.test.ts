import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function runBootstrap(env: Partial<NodeJS.ProcessEnv>, args: string[] = []) {
  return spawnSync(
    process.execPath,
    [resolve("scripts/bootstrap-vercel.mjs"), ...args],
    {
      env: { NODE_ENV: "test", ...env },
      encoding: "utf8",
    },
  );
}

describe("release database targeting", () => {
  it.each([
    {},
    { VERCEL: "1", VERCEL_ENV: "preview" },
    { VERCEL: "1", VERCEL_ENV: "development" },
    { VERCEL: "1" },
  ])(
    "skips automatic database setup outside Vercel Production",
    (environment) => {
      const result = runBootstrap(environment);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("skipped");
    },
  );

  it("honors the existing opt-out for independently managed production databases", () => {
    expect(
      runBootstrap({
        VERCEL: "1",
        VERCEL_ENV: "production",
        SKIP_SUPABASE_BOOTSTRAP: "1",
      }).status,
    ).toBe(0);
  });

  it("allows the first deployment to start without a database", () => {
    expect(runBootstrap({ VERCEL: "1", VERCEL_ENV: "production" }).status).toBe(
      0,
    );
  });

  it("checks runtime secrets before touching a configured production database", () => {
    const result = runBootstrap({
      VERCEL: "1",
      VERCEL_ENV: "production",
      NEXT_PUBLIC_SUPABASE_URL: "https://example.test",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("IP_HASH_SECRET");
  });

  it("requires an explicit target for a manual release", () => {
    const result = runBootstrap({}, ["--apply"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("POSTGRES_URL_NON_POOLING");
  });
});
