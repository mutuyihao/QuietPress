import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { setTimeout } from "node:timers/promises";

const api = process.env.NEXT_PUBLIC_SUPABASE_URL;
assert(
  ["127.0.0.1", "localhost", "[::1]"].includes(new URL(api).hostname),
  "Smoke tests require a local Supabase.",
);
const credentials = {
  email: process.env.ADMIN_EMAIL,
  password: process.env.INITIAL_ADMIN_PASSWORD,
};
function apiClient() {
  return createClient(api, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function publishDraft(origin) {
  const admin = apiClient();
  const publicReader = apiClient();
  const { data, error } = await admin.auth.signInWithPassword(credentials);
  if (error) throw error;
  const id = randomUUID();
  const slug = `smoke-${id}`;
  const title = `QuietPress smoke ${id}`;
  const readAsVisitor = () =>
    publicReader
      .from("posts")
      .select("published_at")
      .eq("id", id)
      .maybeSingle()
      .throwOnError();
  const publish = () =>
    admin
      .rpc("quietpress_update_post_status", {
        post_ids: [id],
        next_status: "published",
      })
      .throwOnError();

  await admin
    .from("posts")
    .insert({
      id,
      title,
      slug,
      content_markdown: "A local smoke test.",
      status: "draft",
      author_id: data.user.id,
    })
    .throwOnError();
  try {
    assert.equal((await readAsVisitor()).data, null);
    await publish();
    const publishedAt = (await readAsVisitor()).data?.published_at;
    assert(publishedAt, "Published draft must be readable without signing in.");
    await publish();
    assert.equal((await readAsVisitor()).data?.published_at, publishedAt);
    const page = await fetch(`${origin}/posts/${slug}`);
    assert.equal(page.status, 200);
    assert(
      (await page.text()).includes(title),
      "Published article must render on the public site.",
    );
  } finally {
    await admin.from("posts").delete().eq("id", id).throwOnError();
  }
}

const origin = "http://localhost:3000";
const server = spawn(
  process.execPath,
  [
    "node_modules/next/dist/bin/next",
    "start",
    "--hostname",
    "localhost",
    "--port",
    "3000",
  ],
  { stdio: "inherit" },
);

try {
  let health;
  for (let attempt = 0; attempt < 60; attempt++) {
    if (server.exitCode !== null)
      throw new Error("Next.js exited during startup.");
    try {
      health = await fetch(`${origin}/api/health?deep=1`, {
        signal: AbortSignal.timeout(5000),
      });
      break;
    } catch {
      await setTimeout(1000);
    }
  }
  assert(health, "Local health check timed out during startup.");
  const { data: healthData } = await health.json();
  const failedChecks = Object.entries(healthData?.checks ?? {})
    .filter(([, check]) => check.status !== "ok")
    .map(([name, check]) => `${name}=${check.status}`);
  assert(
    health.ok && healthData?.status === "healthy",
    `Local health check failed (HTTP ${health.status}): ${failedChecks.join(", ")}`,
  );

  const post = await fetch(`${origin}/posts/welcome-to-quietpress`);
  assert.equal(post.status, 200);
  assert.match(await post.text(), /欢迎使用 QuietPress/);

  const login = await fetch(`${origin}/api/auth/login`, {
    method: "POST",
    headers: { origin },
    redirect: "manual",
    body: new URLSearchParams({
      ...credentials,
      next: "/admin",
    }),
  });
  assert.equal(login.status, 303);
  assert.equal(
    new URL(login.headers.get("location"), origin).pathname,
    "/admin",
  );
  const cookie = login.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  assert(cookie, "Admin login did not establish a session");
  const dashboard = await fetch(`${origin}/admin`, {
    headers: { cookie },
    redirect: "manual",
  });
  assert.equal(dashboard.status, 200);
  assert.match(await dashboard.text(), /管理后台/);
  await publishDraft(origin);
  console.log(
    "Local smoke passed: health, seeded page, admin login, dashboard and draft publication.",
  );
} finally {
  server.kill();
}
