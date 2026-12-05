// Run against a credential-free build. All installation data lives in a temporary volume.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

const directory = await mkdtemp(join(tmpdir(), "quietpress-setup-smoke-"));
const port = 33279;
const origin = "http://127.0.0.1:" + port;
const setupKey = randomBytes(32).toString("hex");
const form = {
  provider: "sqlite",
  siteName: "QuietPress installation test",
  siteUrl: origin,
  email: "owner@example.test",
  password: randomBytes(24).toString("hex"),
  setupKey,
};
const env = {
  ...process.env,
  PORT: String(port),
  HOSTNAME: "127.0.0.1",
  NODE_ENV: "production",
  QUIETPRESS_DATA_DIR: directory,
  QUIETPRESS_SETUP_TOKEN: setupKey,
};
for (const key of [
  "QUIETPRESS_INSTALLATION",
  "VERCEL",
  "QUIETPRESS_CONFIG_STORE",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SECRET_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
])
  env[key] = "";
let server;
async function start() {
  server = spawn(process.execPath, [".next/standalone/server.js"], {
    env,
    stdio: "inherit",
  });
  for (let attempt = 0; attempt < 60; attempt++) {
    if (server.exitCode !== null) throw Error("Next.js stopped during startup");
    try {
      const response = await fetch(origin + "/api/health", {
        signal: AbortSignal.timeout(2000),
      });
      return (await response.json()).data.status;
    } catch {
      await setTimeout(300);
    }
  }
  throw Error("Timed out waiting for first-run server");
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode) return;
  const closed = once(server, "exit");
  server.kill();
  await closed;
}
try {
  assert.equal(await start(), "setup_required");
  const welcome = await fetch(origin);
  assert.equal(new URL(welcome.url).pathname, "/install");
  assert.match(await welcome.text(), /欢迎使用 QuietPress/);
  const initialize = () =>
    fetch(origin + "/api/install", {
      method: "POST",
      headers: { origin, "Content-Type": "application/json" },
      body: JSON.stringify(form),
    });
  assert.equal((await initialize()).status, 200);
  assert.equal((await initialize()).status, 409);
  await stop();
  assert.equal(await start(), "healthy");
  const login = await fetch(origin + "/api/auth/login", {
    method: "POST",
    headers: { origin },
    body: new URLSearchParams({
      email: form.email,
      password: form.password,
      next: "/admin",
    }),
    redirect: "manual",
  });
  assert.equal(login.status, 303);
  assert.equal(new URL(login.headers.get("location")).pathname, "/admin");
  const cookie = login.headers
    .getSetCookie()
    .map((s) => s.split(";")[0])
    .join("; ");
  assert.ok(cookie);
  const admin = await fetch(origin + "/admin", {
    headers: { cookie },
    redirect: "manual",
  });
  assert.equal(admin.status, 200);
  assert.ok((await (await fetch(origin)).text()).includes(form.siteName));
  console.log(
    "First-run smoke passed: welcome, SQLite installation, setup lock, restart and admin login.",
  );
} finally {
  await stop();
  await rm(directory, { recursive: true, force: true });
}
