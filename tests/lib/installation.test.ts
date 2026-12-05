import { spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getInstallationConfig } from "@/lib/install/config";
import { install, setupSchema } from "@/lib/install/setup";
import { authenticateSqlOwner } from "@/lib/auth/owner";
import { localExecutor } from "@/lib/db/d1/local";

let dir: string;
const key = "fixture-install-key-only-for-this-test";
const form = {
  provider: "sqlite" as const,
  siteUrl: "http://localhost:3000",
  email: "admin@example.test",
  password: "long-local-test-password",
  siteName: "初次安装",
  setupKey: key,
};

describe("installation address validation", () => {
  const postgres = {
    ...form,
    provider: "postgres",
    connectionString: "postgres://localhost/blog",
  };
  const supabase = {
    ...form,
    provider: "supabase",
    url: "https://project.example.test",
    anonKey: "public",
    serviceKey: "private",
    databaseUrl: "postgresql://localhost/blog",
  };

  it.each([
    [form, "siteUrl", "ftp://blog.example.test"],
    [postgres, "connectionString", "postgres://localhost:bad/blog"],
    [supabase, "databaseUrl", "https://db.example.test/blog"],
    [supabase, "url", "not a URL"],
  ] as const)("reports the invalid field in case %#", (input, field, value) => {
    const result = setupSchema.safeParse({ ...input, [field]: value });
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([[field]]);
  });

  it.each([
    "PostGreSQL://owner:p%40%2F@[::1]:5432/blog?sslmode=require",
    "postgres:///blog?host=/var/run/postgresql",
  ])(
    "accepts supported PostgreSQL connection formats in case %#",
    (connectionString) => {
      expect(
        setupSchema.safeParse({ ...postgres, connectionString }).success,
      ).toBe(true);
    },
  );
});

describe("first installation", () => {
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "quietpress-install-"));
    for (const name of [
      "VERCEL",
      "QUIETPRESS_INSTALLATION",
      "QUIETPRESS_CONFIG_STORE",
      "SUPABASE_SERVICE_ROLE_KEY",
      "SUPABASE_SECRET_KEY",
      "NEXT_PUBLIC_SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    ])
      vi.stubEnv(name, "");
    vi.stubEnv("QUIETPRESS_DATA_DIR", dir);
    vi.stubEnv("QUIETPRESS_SETUP_TOKEN", key);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });
  it("installs once on a persistent volume, retaining configuration and the first admin", async () => {
    expect(getInstallationConfig()).toBeNull();
    await expect(
      install({ ...form, setupKey: "incorrect" }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(stat(join(dir, "quietpress.sqlite"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const results = await Promise.allSettled([install(form), install(form)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(getInstallationConfig()?.provider).toBe("sqlite");
    const saved = join(dir, "installation.json");
    expect((await stat(saved)).mode & 0o777).toBe(0o600);
    expect(await readFile(saved, "utf8")).not.toContain(form.password);
    const db = localExecutor();
    expect(
      await db.query("select site_name,storage_provider from site_settings"),
    ).toEqual([{ site_name: form.siteName, storage_provider: "local" }]);
    expect(
      await authenticateSqlOwner(db, form.email, form.password),
    ).toBeTruthy();
    await expect(install(form)).rejects.toMatchObject({ status: 409 });
  });
  it("reconnects with the original admin without overriding existing storage settings", async () => {
    await install(form);
    await localExecutor().query(
      "UPDATE site_settings SET storage_provider='r2' WHERE id='main'",
    );
    await rm(join(dir, "installation.json"));
    await install(form);
    expect(
      await localExecutor().query("SELECT storage_provider FROM site_settings"),
    ).toEqual([{ storage_provider: "r2" }]);
  });
  it("releases the installation lock when its process exits", async () => {
    const child = spawn(
      process.execPath,
      [
        "-e",
        `const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync(process.argv[1]); db.exec('BEGIN IMMEDIATE'); process.stdout.write('locked'); setInterval(()=>{},1000);`,
        join(dir, "install-lock.sqlite"),
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    try {
      await once(child.stdout, "data");
      await expect(install(form)).rejects.toMatchObject({ status: 409 });
    } finally {
      const stopped = once(child, "exit");
      child.kill("SIGKILL");
      await stopped;
    }
    await expect(install(form)).resolves.toEqual({ mode: "file" });
  });
  it("keeps malformed and partial installations out of first-run mode", async () => {
    await writeFile(join(dir, "installation.json"), "incomplete");
    expect(() => getInstallationConfig()).toThrow();
    await rm(join(dir, "installation.json"));
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://test.supabase.co");
    expect(() => getInstallationConfig()).toThrow();
  });
  it("prevents a serverless SQLite installation before opening a database", async () => {
    vi.stubEnv("QUIETPRESS_CONFIG_STORE", "environment");
    await expect(install(form)).rejects.toMatchObject({ status: 422 });
    await expect(stat(join(dir, "quietpress.sqlite"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
