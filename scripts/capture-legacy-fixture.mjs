import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";

const root = fileURLToPath(new URL("..", import.meta.url));
const commit = "d5f249348c94a294e0279808e7f4d33c48235290";
const sourcePaths = [
  "lib/db/d1/schema.ts",
  "lib/db/schema-migrations.ts",
  "lib/db/d1/dialect.ts",
  "lib/auth/owner.ts",
];
const args = process.argv.slice(2);
const verifyOnly = args.length === 1 && args[0] === "--verify";
if (!verifyOnly && args.length && (args.length !== 2 || args[0] !== "--output"))
  throw new Error(
    "Usage: node scripts/capture-legacy-fixture.mjs [--output path | --verify]",
  );
const output = verifyOnly
  ? resolve(root, "tests/fixtures/legacy-d5f2493.json")
  : resolve(root, args[1] ?? join(tmpdir(), "quietpress-legacy-d5f2493.json"));
if (verifyOnly) {
  const fixture = JSON.parse(await readFile(output, "utf8"));
  assert.equal(fixture.sourceCommit, commit);
  const expectedSources = sourcePaths.map((path) => ({
    path,
    sha256: createHash("sha256")
      .update(execFileSync("git", ["show", `${commit}:${path}`], { cwd: root }))
      .digest("hex"),
  }));
  assert.deepEqual(fixture.sourceFiles, expectedSources);
  assert.equal(
    createHash("sha256")
      .update(JSON.stringify(fixture.schemaStatements))
      .digest("hex"),
    fixture.schemaSha256,
  );
  assert.equal(
    createHash("sha256")
      .update(JSON.stringify(fixture.seedStatements))
      .digest("hex"),
    fixture.seedSha256,
  );
  console.log(
    `Verified legacy fixture sources and SQL/data digests against ${commit}`,
  );
} else {
  const directory = await mkdtemp(join(tmpdir(), "quietpress-legacy-capture-"));
  try {
    const sourceFiles = [];
    for (const path of sourcePaths) {
      const source = execFileSync("git", ["show", `${commit}:${path}`], {
        cwd: root,
        encoding: "utf8",
      });
      const target = join(directory, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, source);
      sourceFiles.push({
        path,
        sha256: createHash("sha256").update(source).digest("hex"),
      });
    }
    const entry = join(directory, "capture.ts");
    await writeFile(
      entry,
      String.raw`
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";
import { initializeD1Schema } from "./lib/db/d1/schema";
import { provisionSqlOwner, authenticateSqlOwner } from "./lib/auth/owner";

async function capture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys=ON");
  const schemaStatements = [];
  let recordingSchema = true;
  const run = ({sql,params=[]}) => sqlite.prepare(sql).all(...params);
  const db = {
    query: async (sql,params=[]) => run({sql,params}),
    batch: async (statements) => {
      if(recordingSchema) schemaStatements.push(...structuredClone(statements));
      sqlite.exec("BEGIN IMMEDIATE");
      try { const rows=statements.map(run); sqlite.exec("COMMIT"); return rows; }
      catch(error) { sqlite.exec("ROLLBACK"); throw error; }
    },
  };
  try {
    await initializeD1Schema(db);
    recordingSchema=false;
    assert.equal(sqlite.prepare("SELECT max(version) AS version FROM quietpress_schema_migrations").get().version,2);
    assert.equal(sqlite.prepare("PRAGMA table_info(posts)").all().some(row=>row.name==="content_version"),false);
    const credentials={email:"legacy-upgrade@example.invalid",password:"legacy-fixture-password-123!"};
    const ownerId=await provisionSqlOwner(db,credentials.email,credentials.password,"local");
    assert.ok(await authenticateSqlOwner(db,credentials.email,credentials.password),"The original version must accept its fixture owner");
    const ids={post:"10000000-0000-4000-8000-000000000001",tag:"10000000-0000-4000-8000-000000000002",parent:"10000000-0000-4000-8000-000000000003",child:"10000000-0000-4000-8000-000000000004",revision:"10000000-0000-4000-8000-000000000005",redirect:"10000000-0000-4000-8000-000000000006",subscriber:"10000000-0000-4000-8000-000000000007"};
    const imageUrl="https://legacy.example.invalid/media/posts/original.png";
    const imageBase64="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    await db.query("UPDATE site_settings SET site_name=?,base_url=?,about_content=?,default_og_image_url=?,updated_at=? WHERE id='main'",["旧站升级样本","https://legacy.example.invalid","About ![original]("+imageUrl+")",imageUrl,"2021-01-02T03:04:05.000Z"]);
    await db.query("INSERT INTO tags(id,name,slug,created_at) VALUES(?,?,?,?)",[ids.tag,"历史标签","legacy-tag","2020-01-01T00:00:00.000Z"]);
    await db.query("INSERT INTO posts(id,title,slug,content_markdown,excerpt,cover_image_url,status,published_at,created_at,updated_at,author_id,views_count) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",[ids.post,"历史文章 / preserved","legacy-post","# Legacy article\n\nOriginal bytes ![picture]("+imageUrl+")","Preserve this excerpt",imageUrl,"published","2020-06-01T01:02:03.000Z","2020-05-01T01:02:03.000Z","2021-02-03T04:05:06.000Z",ownerId,42]);
    await db.query("INSERT INTO post_tags(post_id,tag_id) VALUES(?,?)",[ids.post,ids.tag]);
    await db.query("INSERT INTO comments(id,post_id,author_name,author_email,content,status,created_at) VALUES(?,?,?,?,'Parent','approved',?)",[ids.parent,ids.post,"Fixture reader","reader@example.invalid","2020-07-01T00:00:00.000Z"]);
    await db.query("INSERT INTO comments(id,post_id,parent_id,author_name,content,status,created_at) VALUES(?,?,?,'Fixture reply','Reply','approved',?)",[ids.child,ids.post,ids.parent,"2020-07-02T00:00:00.000Z"]);
    await db.query("INSERT INTO post_revisions(id,post_id,title,content_markdown,excerpt,created_by,created_at) VALUES(?,?,?,?,?,?,?)",[ids.revision,ids.post,"Earlier title","Old body ![picture]("+imageUrl+")","Earlier excerpt",ownerId,"2020-05-01T00:00:00.000Z"]);
    await db.query("INSERT INTO post_slug_redirects(id,post_id,slug,created_at) VALUES(?,?,'legacy-old-url',?)",[ids.redirect,ids.post,"2020-06-01T00:00:00.000Z"]);
    await db.query("INSERT INTO newsletter_subscribers(id,email,status,created_at,updated_at) VALUES(?,'subscriber@example.invalid','active',?,?)",[ids.subscriber,"2020-07-01T00:00:00.000Z","2020-07-01T00:00:00.000Z"]);
    await db.query("INSERT INTO view_events(post_id,viewed_at) VALUES(?,?)",[ids.post,"2020-07-01T00:00:00.000Z"]);
    const tables=["d1_owner","admin_profiles","site_settings","tags","posts","post_tags","comments","post_revisions","post_slug_redirects","newsletter_subscribers","view_events"];
    const seedStatements=[];
    for(const table of tables) {
      for(const row of sqlite.prepare('SELECT * FROM "'+table+'"').all()) {
        const keys=Object.keys(row);
        seedStatements.push({sql:'INSERT '+(table==="site_settings"?'OR REPLACE ':'')+'INTO "'+table+'" ('+keys.map(key=>'"'+key+'"').join(',')+') VALUES ('+keys.map(()=>'?').join(',')+')',params:Object.values(row)});
      }
    }
    const expectedPost=sqlite.prepare("SELECT * FROM posts WHERE id=?").get(ids.post);
    writeFileSync(process.argv[2],JSON.stringify({schemaVersion:2,schemaStatements,seedStatements,credentials,ownerId,ids,image:{url:imageUrl,path:"posts/original.png",base64:imageBase64},expectedPost}));
  } finally { sqlite.close(); }
}
capture().catch(error=>{console.error(error);process.exitCode=1;});
`,
    );
    const bundlePath = join(directory, "capture.cjs");
    const bundle = await rolldown({
      input: entry,
      platform: "node",
      resolve: { alias: { "@": directory } },
    });
    try {
      await bundle.write({
        file: bundlePath,
        format: "cjs",
        codeSplitting: false,
      });
    } finally {
      await bundle.close();
    }
    const capturedPath = join(directory, "captured.json");
    execFileSync(process.execPath, [bundlePath, capturedPath], {
      cwd: directory,
      stdio: ["ignore", "ignore", "inherit"],
    });
    const captured = JSON.parse(await readFile(capturedPath, "utf8"));
    const fixture = {
      format: "quietpress-legacy-database-fixture",
      version: 1,
      sourceCommit: commit,
      sourceFiles,
      generatedAt: new Date().toISOString(),
      reproduction:
        "node scripts/capture-legacy-fixture.mjs --output /tmp/legacy-d5f2493.json",
      schemaSha256: createHash("sha256")
        .update(JSON.stringify(captured.schemaStatements))
        .digest("hex"),
      seedSha256: createHash("sha256")
        .update(JSON.stringify(captured.seedStatements))
        .digest("hex"),
      ...captured,
    };
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, JSON.stringify(fixture, null, 2) + "\n");
    console.log(
      `Captured original schema version ${fixture.schemaVersion} from ${commit} into ${output}`,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
