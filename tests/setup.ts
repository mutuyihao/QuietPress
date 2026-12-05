import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// A fresh directory per test file keeps both workers and real installations apart.
// Tests that need a provider must explicitly supply their own fixture credentials.
const directory = mkdtempSync(join(tmpdir(), "quietpress-test-"));
for (const name of [
  "QUIETPRESS_INSTALLATION",
  "QUIETPRESS_CONFIG_STORE",
  "QUIETPRESS_SETUP_TOKEN",
  "QUIETPRESS_DATABASE_URL",
  "POSTGRES_URL_NON_POOLING",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SECRET_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "NEXT_PUBLIC_SITE_URL",
  "IP_HASH_SECRET",
  "STORAGE_PROVIDER",
  "LOCAL_STORAGE_PATH",
  "S3_ENDPOINT",
  "S3_BUCKET",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "S3_PUBLIC_URL_BASE",
  "VERCEL",
  "VERCEL_ENV",
  "VERCEL_URL",
  "VERCEL_PROJECT_PRODUCTION_URL",
])
  delete process.env[name];
process.env.QUIETPRESS_DATA_DIR = directory;

afterAll(() => rmSync(directory, { recursive: true, force: true }));
