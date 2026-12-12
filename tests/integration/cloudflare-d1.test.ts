import { createRequire } from "node:module";
import { verifyMcpMutationContract } from "../helpers/mcp-mutation-contract";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { getD1Executor } from "@/lib/db/d1/transport";
import { initializeD1Schema } from "@/lib/db/d1/schema";
import { createD1DataClient } from "@/lib/db/d1/client";
import {
  authenticateSqlOwner,
  provisionSqlOwner,
  readOwnerSession,
  revokeOwnerSession,
} from "@/lib/auth/owner";
import { createRepositories } from "@/lib/db";
import { createQuietPressExport } from "@/lib/migration/export";
import type { BackupData } from "@/lib/backup/schema";
import { verifyPostWriteContract } from "../helpers/post-write-contract";
import { verifyImportReceiptContract } from "../helpers/import-receipt-contract";
import { verifyPublicReadContract } from "../helpers/public-read-contract";
import { verifyLegacyUpgrade } from "../helpers/legacy-upgrade";

// Set QUIETPRESS_TEST_MINIFLARE to the module directory of an external Miniflare 4 installation.
// The Worker exposes the D1 REST response shape; SQL and transactions run on its real D1 binding.
const modulePath = process.env.QUIETPRESS_TEST_MINIFLARE;
const endpointPath =
  "/client/v4/accounts/" +
  "f".repeat(32) +
  "/d1/database/12345678-1234-4234-8234-123456789012/query";
const worker = `
export default {
 async fetch(request,env) {
  if(new URL(request.url).pathname!==${JSON.stringify(endpointPath)} || request.method!=="POST" || request.headers.get("authorization")!=="Bearer fixture-only")return new Response(null,{status:403});
  try {
   const body=await request.json();
   const prepare=({sql,params=[]})=>params.length?env.DB.prepare(sql).bind(...params):env.DB.prepare(sql);
   const result=body.batch?await env.DB.batch(body.batch.map(prepare)):[await prepare(body).all()];
   return Response.json({success:true,result,errors:[]});
  } catch {
   return Response.json({success:false,result:[],errors:[{code:7500}]},{status:400});
  }
 }
}`;
interface Runtime {
  ready: Promise<URL>;
  dispose(): Promise<void>;
}

describe.skipIf(!modulePath)("Cloudflare D1 runtime", () => {
  it("upgrades the recorded original schema and preserves the existing owner and content", async () => {
    const { Miniflare } = createRequire(import.meta.url)(modulePath!);
    const runtime: Runtime = new Miniflare({
      modules: true,
      script: worker,
      compatibilityDate: "2025-06-01",
      d1Databases: ["DB"],
      host: "127.0.0.1",
      port: 0,
    });
    try {
      const local = await runtime.ready;
      const networkFetch = globalThis.fetch;
      vi.stubGlobal("fetch", (input: string, init: RequestInit) => {
        if (input !== "https://api.cloudflare.com" + endpointPath)
          throw new Error("Unexpected test endpoint");
        return networkFetch(new URL(endpointPath, local), init);
      });
      const db = getD1Executor({
        provider: "d1",
        accountId: "f".repeat(32),
        databaseId: "12345678-1234-4234-8234-123456789012",
        apiToken: "fixture-only",
        ipHashSecret: "test",
      });
      await verifyLegacyUpgrade(db);
    } finally {
      vi.unstubAllGlobals();
      await runtime.dispose();
    }
  }, 30000);
  it("enforces write/import receipts and complete public read queries", async () => {
    const { Miniflare } = createRequire(import.meta.url)(modulePath!);
    const runtime: Runtime = new Miniflare({
      modules: true,
      script: worker,
      compatibilityDate: "2025-06-01",
      d1Databases: ["DB"],
      host: "127.0.0.1",
      port: 0,
    });
    try {
      const local = await runtime.ready;
      const networkFetch = globalThis.fetch;
      vi.stubGlobal("fetch", (input: string, init: RequestInit) => {
        if (input !== "https://api.cloudflare.com" + endpointPath)
          throw new Error("Unexpected test endpoint");
        return networkFetch(new URL(endpointPath, local), init);
      });
      const db = getD1Executor({
        provider: "d1",
        accountId: "f".repeat(32),
        databaseId: "12345678-1234-4234-8234-123456789012",
        apiToken: "fixture-only",
        ipHashSecret: "test",
      });
      await initializeD1Schema(db);
      const owner = await provisionSqlOwner(
        db,
        "write@example.invalid",
        "fixture-only-password",
      );
      await verifyPostWriteContract(db, owner, "sqlite");
      await verifyImportReceiptContract(db, owner, "sqlite");
      await verifyMcpMutationContract(db, owner, "sqlite");
      await verifyPublicReadContract(db, createD1DataClient(db, "public"));
    } finally {
      vi.unstubAllGlobals();
      await runtime.dispose();
    }
  }, 30000);
  it("round-trips a complete backup, rejects a nonempty target, and rolls back a late restore failure", async () => {
    const { Miniflare } = createRequire(import.meta.url)(modulePath!);
    const runtime: Runtime = new Miniflare({
      modules: true,
      script: worker,
      compatibilityDate: "2025-06-01",
      d1Databases: ["DB"],
      host: "127.0.0.1",
      port: 0,
    });
    try {
      const local = await runtime.ready;
      const networkFetch = globalThis.fetch;
      vi.stubGlobal("fetch", (input: string, init: RequestInit) => {
        if (input !== "https://api.cloudflare.com" + endpointPath)
          throw new Error("Unexpected test endpoint");
        return networkFetch(new URL(endpointPath, local), init);
      });
      const db = getD1Executor({
        provider: "d1",
        accountId: "f".repeat(32),
        databaseId: "12345678-1234-4234-8234-123456789012",
        apiToken: "fixture-only",
        ipHashSecret: "test",
      });
      await initializeD1Schema(db);
      const owner = await provisionSqlOwner(
        db,
        "backup@example.invalid",
        "fixture-only-password",
      );
      const admin = createD1DataClient(db, "admin", owner);
      const reader = createD1DataClient(db, "public");
      const post = randomUUID(),
        tag = randomUUID(),
        parent = randomUUID(),
        child = randomUUID();
      await db.batch([
        {
          sql: "UPDATE site_settings SET site_name='Backup source',base_url='https://source.example'",
        },
        {
          sql: "INSERT INTO posts(id,title,slug,content_markdown,author_id) VALUES(?,'Backup','backup','Body',?)",
          params: [post, owner],
        },
        {
          sql: "INSERT INTO tags(id,name,slug) VALUES(?,'Tag','tag')",
          params: [tag],
        },
        {
          sql: "INSERT INTO post_tags(post_id,tag_id) VALUES(?,?)",
          params: [post, tag],
        },
        {
          sql: "INSERT INTO comments(id,post_id,content,author_email) VALUES(?,?,'Parent','private@example.invalid')",
          params: [parent, post],
        },
        {
          sql: "INSERT INTO comments(id,post_id,parent_id,content) VALUES(?,?,?,'Child')",
          params: [child, post, parent],
        },
        {
          sql: "INSERT INTO post_revisions(id,post_id,title,content_markdown) VALUES(?,?,'Before','Old body')",
          params: [randomUUID(), post],
        },
        {
          sql: "INSERT INTO post_slug_redirects(id,post_id,slug) VALUES(?,?,'old')",
          params: [randomUUID(), post],
        },
        {
          sql: "INSERT INTO newsletter_subscribers(id,email) VALUES(?,'subscriber@example.invalid')",
          params: [randomUUID()],
        },
        { sql: "INSERT INTO view_events(post_id) VALUES(?)", params: [post] },
      ]);
      const exported = await admin.rpc("quietpress_export_backup");
      expect(exported.error).toBeNull();
      const payload = exported.data as BackupData;
      const compact = await admin.rpc(
        "quietpress_export_backup_without_view_events",
      );
      expect(compact.error).toBeNull();
      expect(compact.data).toEqual({
        ...payload,
        view_events: [],
        view_events_omitted: true,
      });
      expect(payload.view_events).toHaveLength(1);
      expect(
        (await reader.rpc("quietpress_export_backup_without_view_events"))
          .error,
      ).toBeTruthy();
      expect(JSON.stringify(payload)).not.toContain("password_hash");
      expect(payload.comments).toHaveLength(2);
      const restore = () =>
        admin.rpc("quietpress_restore_backup", { payload, editor_id: owner });

      expect((await reader.rpc("quietpress_export_backup")).error).toBeTruthy();
      expect(
        (
          await reader.rpc("quietpress_restore_backup", {
            payload,
            editor_id: owner,
          })
        ).error,
      ).toBeTruthy();
      // The empty-target assertion runs inside D1's batch transaction.
      expect((await restore()).error).toBeTruthy();
      expect(await db.query("SELECT id FROM posts")).toEqual([{ id: post }]);
      expect(await db.query("SELECT id FROM comments")).toHaveLength(2);

      await db.batch([
        { sql: "DELETE FROM posts" },
        { sql: "DELETE FROM tags" },
        { sql: "DELETE FROM newsletter_subscribers" },
        {
          sql: "UPDATE site_settings SET site_name='Target unchanged',base_url='https://target.example',storage_provider='local'",
        },
      ]);
      // Force an actual database error after the restore has already updated
      // settings and inserted posts/tags; this is not a mocked RPC failure.
      await db.query(
        "CREATE TRIGGER backup_reject_comment BEFORE INSERT ON comments BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END",
      );
      expect((await restore()).error).toBeTruthy();
      expect(await db.query("SELECT id FROM posts")).toEqual([]);
      expect(await db.query("SELECT id FROM tags")).toEqual([]);
      expect(await db.query("SELECT site_name FROM site_settings")).toEqual([
        { site_name: "Target unchanged" },
      ]);
      await db.query("DROP TRIGGER backup_reject_comment");

      expect(await restore()).toMatchObject({
        error: null,
        data: {
          posts: 1,
          tags: 1,
          comments: 2,
          post_revisions: 1,
          post_slug_redirects: 1,
          newsletter_subscribers: 1,
          view_events: 1,
        },
      });
      expect(
        await db.query("SELECT id,parent_id FROM comments ORDER BY content"),
      ).toEqual([
        { id: child, parent_id: parent },
        { id: parent, parent_id: null },
      ]);
      expect(
        await db.query("SELECT base_url,storage_provider FROM site_settings"),
      ).toEqual([
        { base_url: "https://target.example", storage_provider: "local" },
      ]);
      const restored = await admin.rpc("quietpress_export_backup");
      expect(restored.error).toBeNull();
      for (const table of [
        "posts",
        "tags",
        "post_tags",
        "post_revisions",
        "post_slug_redirects",
        "newsletter_subscribers",
        "view_events",
      ] as const)
        expect(restored.data[table]).toEqual(payload[table]);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await runtime.dispose();
    }
  }, 30000);

  it("installs through HTTP, publishes, rolls back an incomplete save, and round-trips the content", async () => {
    const { Miniflare } = createRequire(import.meta.url)(modulePath!);
    const runtime: Runtime = new Miniflare({
      modules: true,
      script: worker,
      compatibilityDate: "2025-06-01",
      d1Databases: ["DB"],
      host: "127.0.0.1",
      port: 0,
    });
    try {
      const local = await runtime.ready;
      const networkFetch = globalThis.fetch;
      vi.stubGlobal("fetch", (input: string, init: RequestInit) => {
        if (input !== "https://api.cloudflare.com" + endpointPath)
          throw new Error("Unexpected test endpoint");
        return networkFetch(new URL(endpointPath, local), init);
      });
      vi.stubEnv("S3_ENDPOINT", "");
      const db = getD1Executor({
        provider: "d1",
        accountId: "f".repeat(32),
        databaseId: "12345678-1234-4234-8234-123456789012",
        apiToken: "fixture-only",
        ipHashSecret: "test",
      });
      await Promise.all([initializeD1Schema(db), initializeD1Schema(db)]);
      const actor = await provisionSqlOwner(
        db,
        "owner@example.invalid",
        "fixture-only-password",
      );
      const session = await authenticateSqlOwner(
        db,
        "owner@example.invalid",
        "fixture-only-password",
      );
      expect(await readOwnerSession(db, session!)).toMatchObject({ id: actor });
      const admin = createD1DataClient(db, "admin", actor),
        reader = createD1DataClient(db, "public");
      const id = randomUUID(),
        tag = randomUUID();
      await admin.from("tags").insert({ id: tag, name: "Tag", slug: "tag" });
      const save = (
        fields: Record<string, unknown>,
        tags: string[] | null,
        isNew = false,
      ) =>
        admin.rpc("quietpress_save_post", {
          post_id: id,
          is_new: isNew,
          editor_id: actor,
          post_fields: fields,
          tag_ids: tags,
        });
      expect(
        await save(
          {
            title: "D1 中文",
            slug: "hello",
            content_markdown: "Body",
            status: "draft",
          },
          [tag],
          true,
        ),
      ).toMatchObject({ data: id, error: null });
      const posts = createRepositories(reader).posts;
      expect((await posts.list()).total).toBe(0);
      expect((await save({ status: "published" }, null)).error).toBeNull();
      expect((await posts.listByTag("tag")).items).toMatchObject([
        { slug: "hello", tags: [{ id: tag }] },
      ]);
      expect(
        await reader.rpc("search_posts", { search_query: "中文" }),
      ).toMatchObject({ data: [{ id }] });
      expect(
        (await save({ title: "Changed" }, [randomUUID()])).error,
      ).toBeTruthy();
      expect(await posts.getBySlug("hello")).toMatchObject({
        title: "D1 中文",
        tags: [{ id: tag }],
      });
      const exported = await createQuietPressExport(admin);
      expect(
        await admin.rpc("import_quietpress_export_v1", {
          payload: exported,
          choices: { postConflicts: { hello: "duplicate" } },
          import_settings: true,
        }),
      ).toMatchObject({ data: { posts_duplicated: 1 }, error: null });
      expect(await posts.getBySlug("hello-imported")).toMatchObject({
        title: "D1 中文",
        tags: [{ id: tag }],
      });
      const repo = createRepositories(admin).posts;
      expect(await repo.updateStatus([id, randomUUID()], "archived")).toEqual([
        { id, slug: "hello" },
      ]);
      expect(await repo.updateStatus([id], "archived")).toEqual([]);
      expect(await repo.deleteBatch([id, randomUUID()])).toEqual([
        { id, slug: "hello" },
      ]);
      await revokeOwnerSession(db, session!);
      expect(await readOwnerSession(db, session!)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await runtime.dispose();
    }
  }, 30000);
});
