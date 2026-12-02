import { createRequire } from "node:module";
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
      expect(await posts.listByTag("tag")).toMatchObject([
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
