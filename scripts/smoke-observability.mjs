// Requires an existing credential-free production standalone build. Owns and
// removes its temporary SQLite installation; never uses a connected database.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const arguments_ = process.argv.slice(2);
assert(
  arguments_.length === 0 ||
    (arguments_.length === 2 && arguments_[0] === "--port"),
  "Usage: node scripts/smoke-observability.mjs [--port 3229]",
);
const port = Number(arguments_[1] ?? 3229);
assert(
  Number.isInteger(port) && port > 0 && port < 65536,
  "Invalid smoke port",
);
const probe = createServer();
await new Promise((ready, reject) => {
  probe.once("error", reject);
  probe.listen(port, "127.0.0.1", ready);
});
await new Promise((closed) => probe.close(closed));

const directory = await mkdtemp(join(tmpdir(), "quietpress-observability-"));
const origin = `http://127.0.0.1:${port}`;
const setupKey = randomBytes(32).toString("hex");
const password = randomBytes(24).toString("hex");
const cronSecret = randomBytes(32).toString("hex");
const env = { ...process.env };
for (const name of Object.keys(env)) {
  if (
    /^(?:SUPABASE_|NEXT_PUBLIC_SUPABASE_|S3_|R2_|CLOUDFLARE_|VERCEL|AWS_)/.test(
      name,
    ) ||
    [
      "QUIETPRESS_INSTALLATION",
      "QUIETPRESS_CONFIG_STORE",
      "STORAGE_PROVIDER",
      "LOCAL_STORAGE_PATH",
      "NEXT_PUBLIC_SITE_URL",
      "IP_HASH_SECRET",
      "DATABASE_URL",
      "POSTGRES_URL_NON_POOLING",
    ].includes(name)
  )
    env[name] = "";
}
Object.assign(env, {
  NODE_ENV: "production",
  HOSTNAME: "127.0.0.1",
  PORT: String(port),
  QUIETPRESS_DATA_DIR: directory,
  QUIETPRESS_SETUP_TOKEN: setupKey,
  CRON_SECRET: cronSecret,
  QUIETPRESS_LOG_SAMPLE_RATE: "1",
  QUIETPRESS_SLOW_REQUEST_MS: "0",
});
const events = [];
const server = spawn(
  process.execPath,
  [resolve(".next/standalone/server.js")],
  { env, cwd: directory, stdio: ["ignore", "pipe", "pipe"] },
);
for (const stream of [server.stdout, server.stderr]) {
  let pending = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    pending += chunk;
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      try {
        const value = JSON.parse(line);
        if (value && value.msg && events.length < 500) events.push(value);
      } catch {}
    }
  });
}
let stopped = false;
async function cleanup() {
  if (stopped) return;
  stopped = true;
  if (server.exitCode === null && !server.signalCode) {
    const closed = once(server, "exit");
    server.kill("SIGTERM");
    const force = setTimeout(() => server.kill("SIGKILL"), 5000);
    force.unref();
    await closed;
    clearTimeout(force);
  }
  await rm(directory, { recursive: true, force: true });
}
process.once("SIGTERM", () => void cleanup().then(() => process.exit()));
process.once("SIGINT", () => void cleanup().then(() => process.exit()));

try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null)
      throw new Error(
        "Production observability server exited before readiness",
      );
    try {
      const response = await fetch(origin + "/api/health", {
        signal: AbortSignal.timeout(1000),
      });
      if (
        response.ok &&
        (await response.json()).data.status === "setup_required"
      ) {
        ready = true;
        break;
      }
    } catch {}
    await sleep(200);
  }
  assert(ready, "Production observability server did not become ready");
  const installed = await fetch(origin + "/api/install", {
    method: "POST",
    headers: {
      origin,
      "Content-Type": "application/json",
      "x-request-id": "obs-install",
    },
    body: JSON.stringify({
      provider: "sqlite",
      siteName: "Observability fixture",
      siteUrl: origin,
      email: "observe@example.test",
      password,
      setupKey,
    }),
  });
  assert.equal(installed.status, 200, "Isolated installation failed");
  const health = await fetch(origin + "/api/health?deep=1", {
    headers: { "x-request-id": "obs-health" },
  });
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("x-request-id"), "obs-health");
  const login = await fetch(origin + "/api/auth/login", {
    method: "POST",
    redirect: "manual",
    headers: { origin },
    body: new URLSearchParams({
      email: "observe@example.test",
      password,
      next: "/admin",
    }),
  });
  assert.equal(login.status, 303, "Fixture login failed");
  const cookie = login.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ");
  assert(cookie, "Fixture login did not issue a session");
  const media = await fetch(origin + "/api/admin/media?limit=1", {
    headers: { cookie, "x-request-id": "obs-media" },
  });
  assert.equal(media.status, 200, "Fixture storage operation failed");
  const heartbeat = await fetch(origin + "/api/cron/publish-scheduled", {
    headers: {
      authorization: `Bearer ${cronSecret}`,
      "x-request-id": "obs-cron",
    },
  });
  assert.equal(heartbeat.status, 200);
  assert.equal((await heartbeat.json()).data.published, 0);
  // Validate an actual transition, including anonymous visibility and retry,
  // using only the disposable database created by this smoke test.
  const due = randomUUID();
  const future = randomUUID();
  const fixture = new DatabaseSync(join(directory, "quietpress.sqlite"));
  try {
    const insert = fixture.prepare(
      "INSERT INTO posts(id,title,slug,content_markdown,status,published_at) VALUES(?,?,?,'Body','scheduled',?)",
    );
    insert.run(due, "Ready", due, "2020-01-01T00:00:00.000Z");
    insert.run(future, "Later", future, "2099-01-01T00:00:00.000Z");
    const feed = async () => {
      const response = await fetch(origin + "/rss.xml");
      assert.equal(response.status, 200);
      return response.text();
    };
    const before = await feed();
    assert(!before.includes(due) && !before.includes(future));
    for (const expected of [1, 0]) {
      const response = await fetch(origin + "/api/cron/publish-scheduled", {
        headers: { authorization: `Bearer ${cronSecret}` },
      });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).data.published, expected);
    }
    const after = await feed();
    assert(
      after.includes(due) && !after.includes(future),
      "The feed must show exactly the due post",
    );
    assert.equal(
      fixture.prepare("SELECT status FROM posts WHERE id=?").get(future).status,
      "scheduled",
    );
  } finally {
    fixture.close();
  }
  const rejected = await fetch(origin + "/api/cron/publish-scheduled", {
    headers: { "x-request-id": "invalid/request id" },
  });
  assert.equal(rejected.status, 401);
  assert.match(rejected.headers.get("x-request-id"), /^[a-f0-9-]{36}$/);

  for (
    let attempt = 0;
    attempt < 20 &&
    !events.some(
      (event) => event.msg === "api request completed" && event.status === 401,
    );
    attempt++
  )
    await sleep(50);
  const completed = (requestId) =>
    events.find(
      (event) =>
        event.msg === "api request completed" && event.requestId === requestId,
    );
  assert(
    events.some(
      (event) =>
        event.level === "info" &&
        event.msg === "scheduled publication heartbeat" &&
        event.published === 0 &&
        event.requestId === "obs-cron",
    ),
    "Production info/cron heartbeat output was stripped",
  );
  assert(
    events.some((event) => event.level === "warn" && event.status === 401),
    "Production warning output was stripped",
  );
  assert(
    completed("obs-health")?.operationMetrics.database.count >= 2,
    "Production database metrics are missing",
  );
  assert(
    completed("obs-media")?.operationMetrics.storage.count >= 1,
    "Production storage metrics are missing",
  );
  for (const event of events.filter(
    (entry) => entry.msg === "api request completed",
  )) {
    assert(Number.isFinite(event.durationMs) && event.durationMs >= 0);
    assert.equal(event.sampleRate, 1);
    assert(event.captureReason && event.route && event.requestId);
  }
  const serialized = JSON.stringify(events);
  for (const secret of [
    setupKey,
    password,
    cronSecret,
    directory,
    "invalid/request id",
  ])
    assert(
      !serialized.includes(secret),
      "Request logs included fixture credentials, a filesystem path or an untrusted request ID",
    );
  console.log(
    "Production observability smoke passed: info/warn, scheduled publication and retry, RSS visibility, request IDs, database and storage metrics.",
  );
} finally {
  await cleanup();
}
