import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";

const directory = await mkdtemp(join(tmpdir(), "quietpress-e2e-"));
const origin = "http://127.0.0.1:3217";
const setupKey = randomBytes(32).toString("hex");
const env = {
  ...process.env,
  NODE_ENV: "production",
  HOSTNAME: "127.0.0.1",
  PORT: "3217",
  QUIETPRESS_DATA_DIR: directory,
  QUIETPRESS_SETUP_TOKEN: setupKey,
  // Each browser fixture sends its own X-Forwarded-For identity. Keep this
  // override local to the isolated test server; production limits stay intact.
  TRUSTED_PROXY_HOPS: "1",
};
for (const key of [
  "QUIETPRESS_INSTALLATION",
  "QUIETPRESS_CONFIG_STORE",
  "VERCEL",
  "VERCEL_ENV",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SECRET_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "STORAGE_PROVIDER",
  "NEXT_PUBLIC_SITE_URL",
  "S3_ENDPOINT",
  "S3_BUCKET",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "S3_PUBLIC_URL_BASE",
])
  env[key] = "";
await cp(".next/static", ".next/standalone/.next/static", { recursive: true });
await cp("public", ".next/standalone/public", { recursive: true });
const server = spawn(process.execPath, [".next/standalone/server.js"], {
  env,
  stdio: "inherit",
});
let cleaning = false;
async function cleanup() {
  if (cleaning) return;
  cleaning = true;
  if (server.exitCode === null && !server.signalCode) {
    const closed = once(server, "exit");
    server.kill();
    await closed;
  }
  await rm(directory, { recursive: true, force: true });
}
process.on("SIGTERM", () => void cleanup().then(() => process.exit()));
process.on("SIGINT", () => void cleanup().then(() => process.exit()));
try {
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (server.exitCode !== null)
      throw new Error("E2E server stopped before startup");
    try {
      if (
        (
          await fetch(origin + "/api/health", {
            signal: AbortSignal.timeout(1000),
          })
        ).ok
      ) {
        ready = true;
        break;
      }
    } catch {}
    await setTimeout(250);
  }
  assert(ready, "E2E server startup timed out");
  const response = await fetch(origin + "/api/install", {
    method: "POST",
    headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      provider: "sqlite",
      siteName: "QuietPress E2E",
      siteUrl: origin,
      email: "e2e@example.test",
      password: "quietpress-e2e-password-123!",
      setupKey,
    }),
  });
  assert.equal(response.status, 200, "Isolated E2E installation failed");
  const db = new DatabaseSync(join(directory, "quietpress.sqlite"));
  const post = randomUUID();
  db.prepare(
    "INSERT INTO posts(id,title,slug,content_markdown,status,published_at) VALUES(?,'E2E comment target','e2e-comments','Browser comment regression','published','2026-01-01T00:00:00.000Z')",
  ).run(post);
  const insert = db.prepare(
    "INSERT INTO comments(id,post_id,author_name,content,status,created_at) VALUES(?,?,'E2E reader',?,'approved',?)",
  );
  for (let i = 1; i <= 110; i++)
    insert.run(
      randomUUID(),
      post,
      `E2E approved comment ${String(i).padStart(3, "0")}`,
      new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
    );
  const insertArticle = db.prepare(
    "INSERT INTO posts(id,title,slug,excerpt,content_markdown,status,published_at,updated_at,views_count) VALUES(?,?,?,?,?,?,?,?,?)",
  );
  for (let i = 1; i <= 151; i++) {
    const number = String(i).padStart(3, "0");
    insertArticle.run(
      randomUUID(),
      `E2E indexed article ${number}`,
      `e2e-indexed-${number}`,
      i === 151 ? "cross-page-needle" : "Index regression fixture",
      `FULL_BODY_ONLY_IN_DETAILS_${number}: Isolated browser fixture`,
      i <= 101 ? "draft" : "published",
      i <= 101 ? null : "2026-01-01T00:00:00.000Z",
      new Date(Date.UTC(2026, 0, 1, 0, 151 - i)).toISOString(),
      i === 151 ? 9999 : i,
    );
  }
  db.close();
  const media = join(directory, "media", "e2e");
  await mkdir(media, { recursive: true });
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  for (let i = 1; i <= 65; i++)
    await writeFile(
      join(media, `fixture-${String(i).padStart(3, "0")}.png`),
      png,
    );
  console.log("QUIETPRESS_E2E_READY");
  await once(server, "exit");
} finally {
  await cleanup();
}
