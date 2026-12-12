import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { cpus, platform, arch } from "node:os";
import { basename, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { createD1DataClient } from "@/lib/db/d1/client";
import { decodeRow, project } from "@/lib/db/d1/projection";
import { initializeD1Schema } from "@/lib/db/d1/schema";
import { dialects } from "@/lib/db/d1/dialect";
import type { D1Executor, D1Statement } from "@/lib/db/d1/transport";
import type { DataClient } from "@/lib/db/data-client";
import {
  SupabasePostRepository,
  POST_WITH_TAGS_SELECT,
  mapNestedPost,
  type NestedPostRow,
} from "@/lib/db/supabase/posts";

export const BENCHMARK_SEED = 0x51a7e202;
const BODY_BYTES = 16 * 1024;
const FIXED_NOW = "2026-01-01T00:00:00.000Z";
const words =
  "article archive author browser cache character client comment content context contract cursor database date design detail document draft editor event example export field filter fixture format function history image import index input journal label language latency library link list local markdown media message method migration model network object operation order output package page paragraph performance picture platform policy portable preview process project publication query reader record recovery relation request response result revision route schema search selection sentence server session settings snapshot source stable status storage summary system table target text title transaction update upload validation value version website window writing".split(
    " ",
  );

export function fixtureUuid(kind: string, index: number): string {
  const hex = createHash("sha256")
    .update(`${BENCHMARK_SEED}:${kind}:${index}`)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function fixtureBody(index: number): string {
  let state = (BENCHMARK_SEED ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
  let content = `# Benchmark article ${index + 1}\n\n`;
  for (let paragraph = 0; content.length < BODY_BYTES; paragraph++) {
    if (paragraph % 7 === 0)
      content += `\n## Section ${paragraph + 1}: ${words[next() % words.length]}\n\n`;
    for (let sentence = 0; sentence < 4; sentence++) {
      const terms = Array.from(
        { length: 13 },
        () => words[next() % words.length],
      );
      content += `${terms.join(" ")} (${next() % 100000}). `;
    }
    content += "\n\n";
  }
  return content.slice(0, BODY_BYTES);
}

interface SqlMetrics {
  executorCalls: number;
  sqlStatements: number;
  returnedRows: number;
  returnedJsonBytes: number;
}
function emptyMetrics(): SqlMetrics {
  return {
    executorCalls: 0,
    sqlStatements: 0,
    returnedRows: 0,
    returnedJsonBytes: 0,
  };
}

export async function createBenchmarkFixture(size: number) {
  // This connection never uses installationDirectory, environment credentials or a real database file.
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys=ON");
  let metrics = emptyMetrics();
  let captureBytes = false;
  let returned: Record<string, unknown>[][] = [];
  const execute = ({ sql, params = [] }: D1Statement) => {
    const rows = sqlite.prepare(sql).all(...(params as SQLInputValue[]));
    metrics.sqlStatements++;
    metrics.returnedRows += rows.length;
    if (captureBytes) returned.push(rows);
    return rows;
  };
  const db: D1Executor = {
    async query(sql, params) {
      metrics.executorCalls++;
      return execute({ sql, params });
    },
    async batch(statements) {
      metrics.executorCalls++;
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map(execute);
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  try {
    await initializeD1Schema(db);
    const addTag = sqlite.prepare(
      "INSERT INTO tags(id,name,slug,created_at) VALUES(?,?,?,?)",
    );
    const addPost = sqlite.prepare(
      "INSERT INTO posts(id,title,slug,excerpt,content_markdown,status,seo_title,seo_description,canonical_url,noindex,reading_time_minutes,views_count,published_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    );
    const addLink = sqlite.prepare(
      "INSERT INTO post_tags(post_id,tag_id) VALUES(?,?)",
    );
    const setVersion = sqlite.prepare(
      "UPDATE posts SET content_version=? WHERE id=?",
    );
    const digest = createHash("sha256");
    let indexablePosts = 0;
    const statusCounts = {
      all: size,
      draft: 0,
      scheduled: 0,
      published: 0,
      archived: 0,
    };
    sqlite.exec("BEGIN IMMEDIATE");
    for (let tag = 0; tag < 16; tag++)
      addTag.run(
        fixtureUuid("tag", tag),
        tag === 0 ? "All articles" : `Topic ${tag}`,
        tag === 0 ? "all" : `topic-${tag}`,
        "2024-01-01T00:00:00.000Z",
      );
    for (let index = 0; index < size; index++) {
      const id = fixtureUuid("post", index),
        content = fixtureBody(index);
      const status =
        index % 10 === 0
          ? "draft"
          : index % 10 === 1
            ? "archived"
            : index % 10 === 2
              ? "scheduled"
              : "published";
      statusCounts[status]++;
      const noindex = index % 13 === 0;
      if (status === "published" && !noindex) indexablePosts++;
      const created = new Date(
        Date.UTC(2024, 0, 1) + index * 60_000,
      ).toISOString();
      const updated = new Date(
        Date.UTC(2025, 0, 1) + index * 60_000,
      ).toISOString();
      addPost.run(
        id,
        `Benchmark article ${String(index + 1).padStart(5, "0")}`,
        `benchmark-${index + 1}`,
        content.slice(80, 260).replace(/\s+/g, " "),
        content,
        status,
        `Article ${index + 1} | QuietPress`,
        content.slice(300, 440),
        null,
        Number(noindex),
        8,
        (index * 17) % 10000,
        status === "published"
          ? created
          : status === "scheduled"
            ? "2035-01-01T00:00:00.000Z"
            : null,
        created,
        updated,
      );
      addLink.run(id, fixtureUuid("tag", 0));
      addLink.run(id, fixtureUuid("tag", (index % 15) + 1));
      setVersion.run(fixtureUuid("version", index), id);
      digest.update(id).update(content).update(status).update(updated);
    }
    sqlite.exec("COMMIT");
    sqlite.exec("ANALYZE");
    return {
      db,
      sqlite,
      statusCounts,
      indexablePosts,
      fixtureSha256: digest.digest("hex"),
      reset(capture = false) {
        metrics = emptyMetrics();
        captureBytes = capture;
        returned = [];
      },
      metrics() {
        const returnedJsonBytes = captureBytes
          ? returned.reduce(
              (sum, rows) => sum + Buffer.byteLength(JSON.stringify(rows)),
              0,
            )
          : 0;
        return { ...metrics, returnedJsonBytes };
      },
    };
  } catch (error) {
    sqlite.close();
    throw error;
  }
}

type Fixture = Awaited<ReturnType<typeof createBenchmarkFixture>>;
type Page = {
  items: Array<{ id: string; slug: string; updated_at: string }>;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  statusCounts?: Record<string, number>;
};
const pageResult = (
  items: Page["items"],
  total: number,
  page: number,
  pageSize: number,
) => ({
  items,
  total,
  page,
  pageSize,
  totalPages: Math.ceil(total / pageSize),
});

async function widePublicPage(
  client: DataClient,
  page: number,
  pageSize: number,
): Promise<Page> {
  const { data, count, error } = await client
    .from("posts")
    .select(POST_WITH_TAGS_SELECT, { count: "exact" })
    .eq("status", "published")
    .lte("published_at", FIXED_NOW)
    .order("published_at", { ascending: false })
    .order("id", { ascending: false })
    .range((page - 1) * pageSize, page * pageSize - 1);
  if (error) throw new Error(error.message);
  return pageResult(
    (data ?? []).map((post) => mapNestedPost(post)),
    count ?? 0,
    page,
    pageSize,
  );
}

async function wideTagPage(
  client: DataClient,
  page: number,
  pageSize: number,
): Promise<Page> {
  const tag = await client
    .from("tags")
    .select("*")
    .eq("slug", "all")
    .maybeSingle();
  if (tag.error || !tag.data) throw new Error("Benchmark tag missing");
  const { data, count, error } = await client
    .from("post_tags")
    .select("posts!inner(*, post_tags(tags(*)))", { count: "exact" })
    .eq("tag_id", tag.data.id)
    .eq("posts.status", "published")
    .lte("posts.published_at", FIXED_NOW)
    .order("posts(published_at)", { ascending: false })
    .order("post_id", { ascending: false })
    .range((page - 1) * pageSize, page * pageSize - 1);
  if (error) throw new Error(error.message);
  return pageResult(
    (data ?? []).map((row) =>
      mapNestedPost(
        (Array.isArray(row.posts) ? row.posts[0] : row.posts) as NestedPostRow,
      ),
    ),
    count ?? 0,
    page,
    pageSize,
  );
}

// The previous admin RPC shape, including its single snapshot and status counts.
// The only changed projection is the full article object, not a fabricated payload.
async function wideAdminPage(
  db: D1Executor,
  page: number,
  pageSize: number,
): Promise<Page> {
  const sql = dialects.sqlite;
  const postObject = `${sql.jsonObject}(${project(
    "posts",
    "p",
    POST_WITH_TAGS_SELECT,
    "admin",
    sql,
  )
    .map(
      (column) =>
        `'${column.key}',${column.nested ? sql.jsonValue(column.sql) : column.sql}`,
    )
    .join(",")})`;
  const [row] = await db.query(
    `WITH matched AS (
      SELECT p.* FROM posts p WHERE (?='' OR p.title LIKE ? ESCAPE '\\' OR coalesce(p.excerpt,'') LIKE ? ESCAPE '\\'
        OR EXISTS(SELECT 1 FROM post_tags pt JOIN tags t ON t.id=pt.tag_id WHERE pt.post_id=p.id AND t.name LIKE ? ESCAPE '\\'))
    ), paged AS (SELECT * FROM matched WHERE (?='all' OR status=?) ORDER BY updated_at DESC,id DESC LIMIT ? OFFSET ?)
    SELECT (SELECT ${sql.aggregateArray(`${sql.jsonObject}('status',status,'count',n)`)} FROM (SELECT status,count(*) AS n FROM matched GROUP BY status) counts) AS counts,
      (SELECT ${sql.aggregateArray(postObject)} FROM paged p) AS items`,
    ["", "%%", "%%", "%%", "all", "all", pageSize, (page - 1) * pageSize],
  );
  const counts = JSON.parse(String(row.counts)) as {
    status: string;
    count: number;
  }[];
  const statusCounts: Record<string, number> = {
    all: 0,
    draft: 0,
    scheduled: 0,
    published: 0,
    archived: 0,
  };
  for (const item of counts) {
    statusCounts[item.status] = Number(item.count);
    statusCounts.all += Number(item.count);
  }
  const items = (JSON.parse(String(row.items)) as Record<string, unknown>[])
    .map(decodeRow)
    .map((item) => mapNestedPost(item as unknown as NestedPostRow));
  items.sort(
    (a, b) =>
      b.updated_at.localeCompare(a.updated_at) || b.id.localeCompare(a.id),
  );
  return {
    ...pageResult(items, statusCounts.all, page, pageSize),
    statusCounts,
  };
}

async function wideSitemap(client: DataClient) {
  const rows: ReturnType<typeof mapNestedPost>[] = [];
  let cursor: string | null = null;
  for (;;) {
    let request = client
      .from("posts")
      .select(POST_WITH_TAGS_SELECT)
      .eq("status", "published")
      .lte("published_at", FIXED_NOW)
      .eq("noindex", false)
      .order("id", { ascending: true })
      .limit(1000);
    if (cursor) request = request.gt("id", cursor);
    const { data, error } = await request;
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []).map((row) => mapNestedPost(row)));
    if (!data?.length || data.length < 1000) break;
    cursor = data.at(-1)!.id;
  }
  return rows;
}

function bytes(value: unknown) {
  const json = JSON.stringify(value);
  return {
    jsonBytes: Buffer.byteLength(json),
    gzipBytes: gzipSync(json, { level: 6 }).byteLength,
  };
}
export function percentile(values: number[], fraction: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}

async function compare(
  fixture: Fixture,
  baseline: () => Promise<unknown>,
  optimized: () => Promise<unknown>,
  equivalent: (a: unknown, b: unknown) => void,
  samples: number,
  warmups: number,
  props?: (value: unknown) => unknown,
) {
  const probe = async (run: () => Promise<unknown>) => {
    fixture.reset(true);
    const value = await run();
    return {
      value,
      metrics: {
        ...bytes(value),
        sql: fixture.metrics(),
        ...(props ? { clientPropsJson: bytes(props(value)) } : {}),
      },
    };
  };
  const before = await probe(baseline),
    after = await probe(optimized);
  equivalent(before.value, after.value);
  for (let i = 0; i < warmups; i++) {
    fixture.reset();
    await baseline();
    fixture.reset();
    await optimized();
  }
  const baselineMs: number[] = [],
    optimizedMs: number[] = [];
  const time = async (run: () => Promise<unknown>, timings: number[]) => {
    fixture.reset();
    const start = performance.now();
    await run();
    timings.push(performance.now() - start);
  };
  for (let i = 0; i < samples; i++) {
    // Alternate first position to limit warm-cache and GC ordering bias.
    if (i % 2) {
      await time(optimized, optimizedMs);
      await time(baseline, baselineMs);
    } else {
      await time(baseline, baselineMs);
      await time(optimized, optimizedMs);
    }
  }
  const timings = (values: number[]) => ({
    samples: values.length,
    p50Ms: percentile(values, 0.5),
    p95Ms: percentile(values, 0.95),
  });
  return {
    equivalent: true,
    baseline: { ...before.metrics, timing: timings(baselineMs) },
    optimized: { ...after.metrics, timing: timings(optimizedMs) },
    reduction: {
      jsonPercent:
        100 * (1 - after.metrics.jsonBytes / before.metrics.jsonBytes),
      gzipPercent:
        100 * (1 - after.metrics.gzipBytes / before.metrics.gzipBytes),
      sqlReturnedJsonPercent:
        100 *
        (1 -
          after.metrics.sql.returnedJsonBytes /
            before.metrics.sql.returnedJsonBytes),
    },
  };
}

function samePage(a: unknown, b: unknown) {
  const before = a as Page,
    after = b as Page;
  assert.deepEqual(
    before.items.map((post) => post.id),
    after.items.map((post) => post.id),
  );
  for (const key of [
    "total",
    "page",
    "pageSize",
    "totalPages",
    "statusCounts",
  ] as const)
    assert.deepEqual(before[key], after[key]);
  assert.ok(
    after.items.every((post) => !Object.hasOwn(post, "content_markdown")),
    "Summary still includes article bodies",
  );
}

export interface BenchmarkOptions {
  sizes: number[];
  samples: number;
  warmups: number;
  output?: string;
}
export function parseBenchmarkArgs(args: string[]): BenchmarkOptions {
  const options: BenchmarkOptions = {
    sizes: [100, 1000, 10000],
    samples: 30,
    warmups: 3,
  };
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index],
      value = args[index + 1];
    if (!value) throw new Error(`Missing value for ${flag}`);
    if (flag === "--sizes") options.sizes = value.split(",").map(Number);
    else if (flag === "--samples") options.samples = Number(value);
    else if (flag === "--output") options.output = resolve(value);
    else throw new Error(`Unknown benchmark option: ${flag}`);
  }
  if (
    !options.sizes.length ||
    !options.sizes.every((size) => [100, 1000, 10000].includes(size)) ||
    new Set(options.sizes).size !== options.sizes.length
  )
    throw new Error("--sizes must be unique values from 100,1000,10000");
  if (![30, 50].includes(options.samples))
    throw new Error("--samples must be 30 or 50");
  return options;
}

export async function benchmarkContent(options: BenchmarkOptions) {
  const datasets = [];
  for (const size of options.sizes) {
    const fixture = await createBenchmarkFixture(size);
    try {
      const publicClient = createD1DataClient(fixture.db, "public"),
        adminClient = createD1DataClient(fixture.db, "admin");
      const publicPosts = new SupabasePostRepository(publicClient),
        adminPosts = new SupabasePostRepository(adminClient);
      const scenarios = {
        publicPage: await compare(
          fixture,
          () => widePublicPage(publicClient, 1, 10),
          () => publicPosts.list(1, 10),
          samePage,
          options.samples,
          options.warmups,
        ),
        adminPage: await compare(
          fixture,
          () => wideAdminPage(fixture.db, 2, 50),
          () => adminPosts.listAdmin(2, 50),
          samePage,
          options.samples,
          options.warmups,
          (value) => {
            const page = value as Page;
            return {
              posts: page.items,
              query: "",
              status: "all",
              counts: page.statusCounts,
            };
          },
        ),
        tagPage: await compare(
          fixture,
          () => wideTagPage(publicClient, 2, 10),
          () => publicPosts.listByTag("all", 2, 10),
          samePage,
          options.samples,
          options.warmups,
        ),
        sitemap: await compare(
          fixture,
          () => wideSitemap(publicClient),
          () => publicPosts.listSitemap(),
          (a, b) => {
            const map = (rows: unknown) =>
              (rows as { slug: string; updated_at: string }[]).map(
                ({ slug, updated_at }) => ({ slug, updated_at }),
              );
            assert.deepEqual(map(a), map(b));
            assert.equal((b as unknown[]).length, fixture.indexablePosts);
          },
          options.samples,
          options.warmups,
        ),
      };
      datasets.push({
        posts: size,
        bodyBytesPerPost: BODY_BYTES,
        tagsPerPost: 2,
        statusCounts: fixture.statusCounts,
        indexablePosts: fixture.indexablePosts,
        fixtureSha256: fixture.fixtureSha256,
        scenarios,
      });
      process.stderr.write(
        `Content benchmark completed: ${size} posts, ${options.samples} samples per variant.\n`,
      );
    } finally {
      fixture.sqlite.close();
    }
  }
  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    seed: BENCHMARK_SEED,
    environment: {
      node: process.version,
      platform: platform(),
      arch: arch(),
      cpu: cpus()[0]?.model ?? "unknown",
      sqlite: process.versions.sqlite,
    },
    methodology: {
      engine:
        "isolated in-memory SQLite through actual D1 DataClient and repositories",
      samples: options.samples,
      warmups: options.warmups,
      gzipLevel: 6,
      timing:
        "warm repository calls; excludes fixture creation, byte measurement, gzip and HTTP/browser work",
      returnedBytes: "JSON encoding of SQL executor rows, not network bytes",
      clientProps:
        "Admin component props serialized as JSON, not measured RSC traffic",
      baseline:
        "same filters, ordering and page sizes with full article projection; sitemap excludes noindex posts and uses the same 1000-row id cursor",
      limitations:
        "No claim about end-to-end site speed, cold starts, hosted database latency, browser metrics or production cache hit rates",
    },
    datasets,
  };
}

async function main() {
  const options = parseBenchmarkArgs(process.argv.slice(2));
  const result = await benchmarkContent(options);
  const json = JSON.stringify(result, null, 2) + "\n";
  if (options.output)
    await writeFile(options.output, json, { encoding: "utf8" });
  process.stdout.write(json);
}

if (process.argv[1] && basename(process.argv[1]) === "benchmark-content.cjs") {
  void main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
