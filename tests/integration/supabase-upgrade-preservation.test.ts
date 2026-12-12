import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  inspectSupabaseMigrations,
  upgradeSupabase,
} from "@/scripts/bootstrap-core.mjs";

// A dedicated initially empty Supabase-compatible SQL fixture, never a real site.
const url = process.env.QUIETPRESS_TEST_SUPABASE_UPGRADE_URL;
describe.skipIf(!url)(
  "Supabase forward upgrade preserves existing site data",
  () => {
    let sql: ReturnType<typeof postgres>;
    const owner = randomUUID(),
      article = randomUUID(),
      tag = randomUUID(),
      parent = randomUUID(),
      child = randomUUID();
    const env = { POSTGRES_URL_NON_POOLING: url! };
    const directory = join(process.cwd(), "supabase", "migrations");
    let migrations: { name: string; source: string; checksum: string }[];
    beforeAll(async () => {
      sql = postgres(url!, { max: 1, prepare: false, onnotice: () => {} });
      const [existing] = await sql`SELECT to_regclass('public.posts') AS posts`;
      if (existing.posts !== null)
        throw new Error(
          "Supabase upgrade contract requires its own initially empty disposable database",
        );
      migrations = await Promise.all(
        (await readdir(directory))
          .filter((name) => name.endsWith(".sql"))
          .sort()
          .map(async (name) => {
            const source = await readFile(join(directory, name), "utf8");
            return {
              name,
              source,
              checksum: createHash("sha256").update(source).digest("hex"),
            };
          }),
      );
      await sql.unsafe(`
      DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF; END $$;
      DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF; END $$;
      DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF; END $$;
      CREATE SCHEMA IF NOT EXISTS auth; CREATE SCHEMA IF NOT EXISTS storage;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,encrypted_password text,raw_app_meta_data jsonb,deleted_at timestamptz,banned_until timestamptz);
      CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users(id),created_at timestamptz,not_after timestamptz);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.role',true),'') $$;
      CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text REFERENCES storage.buckets(id),name text,metadata jsonb);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      GRANT USAGE ON SCHEMA public,auth,storage TO anon,authenticated,service_role;
      GRANT ALL ON ALL TABLES IN SCHEMA auth,storage TO service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated,service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon,authenticated,service_role;
    `);
      await sql`INSERT INTO auth.users(id,email,encrypted_password,raw_app_meta_data) VALUES(${owner},'upgrade@example.invalid','fixture-original-password-hash','{"fixture":"preserve"}')`;
      await sql`INSERT INTO auth.sessions VALUES(${randomUUID()},${owner},'2020-01-01','2099-01-01')`;
    });
    afterAll(async () => {
      await sql?.end({ timeout: 5 });
    });

    async function snapshot(columns?: Record<string, string[]>) {
      const keys =
        columns ??
        Object.fromEntries(
          // sql_identifier is an information_schema domain. Aggregate its
          // text values so driver domain-array decoding cannot change shape.
          (
            await sql`SELECT table_schema,table_name,array_agg(column_name::text ORDER BY ordinal_position) AS columns FROM information_schema.columns WHERE table_schema IN ('public','auth','storage') GROUP BY table_schema,table_name ORDER BY table_schema,table_name`
          ).map((row) => [
            `${row.table_schema}.${row.table_name}`,
            row.columns as string[],
          ]),
        );
      const identifiers = (value: string) => `"${value.replaceAll('"', '""')}"`;
      const hashes: Record<string, { count: number; sha256: string }> = {};
      for (const [name, fields] of Object.entries(keys)) {
        const table = name.split(".").map(identifiers).join(".");
        const rows = await sql.unsafe(
          `SELECT ${fields.map(identifiers).join(",")} FROM ${table}`,
        );
        const values = rows.map((row) => JSON.stringify(row)).sort();
        hashes[name] = {
          count: rows.length,
          sha256: createHash("sha256")
            .update(JSON.stringify(values))
            .digest("hex"),
        };
      }
      return { columns: keys, hashes };
    }

    it("reads status without writes, refuses ledger damage, applies pending migrations without changing original columns, and repeats safely", async () => {
      const emptyBefore = await snapshot();
      expect(await inspectSupabaseMigrations(env)).toMatchObject({
        provider: "supabase",
        state: "empty",
        schemaExists: false,
      });
      expect(await snapshot()).toEqual(emptyBefore);
      await expect(upgradeSupabase(env)).rejects.toThrow();
      expect(await snapshot()).toEqual(emptyBefore);
      const prior = migrations.filter(({ name }) => name < "202612050001");
      const pending = migrations.filter(({ name }) => name >= "202612050001");
      expect(pending.map(({ name }) => name)).toEqual(
        expect.arrayContaining([
          "202612050001_admin_post_queries.sql",
          "202612050002_post_write_protocol.sql",
          "202612050003_import_receipts.sql",
          "202612050004_post_summary_queries.sql",
          "202612050005_public_read_queries.sql",
          "202612120001_versioned_post_actions.sql",
          "202612120002_mcp_mutations.sql",
          "202612120003_import_addresses.sql",
          "202612120004_backup_without_view_events.sql",
        ]),
      );
      await sql.begin(async (tx) => {
        for (const migration of prior) await tx.unsafe(migration.source);
      });
      await sql`INSERT INTO public.admin_profiles(user_id,email,created_at) VALUES(${owner},'upgrade@example.invalid','2020-01-01')`;
      await sql`INSERT INTO public.posts(id,title,slug,content_markdown,cover_image_url,status,published_at,created_at,updated_at,author_id,views_count) VALUES(${article},'Preserved content','upgrade-contract','Original markdown','https://media.example.invalid/original.png','published','2020-02-01','2020-01-01','2021-03-04',${owner},42)`;
      await sql`INSERT INTO public.tags(id,name,slug,created_at) VALUES(${tag},'Preserved tag','upgrade-contract','2020-01-01')`;
      await sql`INSERT INTO public.post_tags VALUES(${article},${tag})`;
      await sql`INSERT INTO public.comments(id,post_id,content,status,created_at) VALUES(${parent},${article},'Parent','approved','2020-03-01')`;
      await sql`INSERT INTO public.comments(id,post_id,parent_id,content,status,created_at) VALUES(${child},${article},${parent},'Reply','approved','2020-03-02')`;
      await sql`INSERT INTO public.post_revisions(post_id,title,content_markdown,created_by,created_at) VALUES(${article},'Earlier','Original revision',${owner},'2020-01-01')`;
      await sql`INSERT INTO public.post_slug_redirects(post_id,slug,created_at) VALUES(${article},'upgrade-old-url','2020-02-01')`;
      await sql`INSERT INTO public.newsletter_subscribers(email,created_at,updated_at) VALUES('subscriber@example.invalid','2020-01-01','2020-01-01')`;
      await sql`INSERT INTO public.view_events(post_id,viewed_at) VALUES(${article},'2020-03-01')`;
      await sql`INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('blog-images','original.png','{"size":68,"mimetype":"image/png","fixture":"preserve"}')`;
      const untrackedBefore = await snapshot();
      expect(await inspectSupabaseMigrations(env)).toMatchObject({
        state: "untracked",
        schemaExists: true,
        checksums: "untracked",
      });
      await expect(upgradeSupabase(env)).rejects.toThrow();
      expect(await snapshot()).toEqual(untrackedBefore);
      expect(
        (
          await sql`SELECT to_regclass('public.quietpress_migrations') AS ledger`
        )[0].ledger,
      ).toBeNull();

      await sql.unsafe(
        "CREATE TABLE public.quietpress_migrations(name text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())",
      );
      for (const migration of prior)
        await sql`INSERT INTO public.quietpress_migrations VALUES(${migration.name},${migration.checksum},'2026-12-01')`;
      const before = await snapshot();
      const pendingStatus = await inspectSupabaseMigrations(env);
      expect(pendingStatus).toMatchObject({
        state: "pending",
        checksums: "verified",
        applied: prior.map(({ name }) => name),
        pending: pending.map(({ name }) => name),
      });
      expect(await snapshot()).toEqual(before);
      const missing = prior[1];
      await sql`DELETE FROM public.quietpress_migrations WHERE name=${missing.name}`;
      const missingBefore = await snapshot();
      await expect(inspectSupabaseMigrations(env)).rejects.toThrow();
      await expect(upgradeSupabase(env)).rejects.toThrow();
      expect(await snapshot()).toEqual(missingBefore);
      await sql`INSERT INTO public.quietpress_migrations VALUES(${missing.name},${missing.checksum},'2026-12-01')`;
      await sql`UPDATE public.quietpress_migrations SET checksum=${"0".repeat(64)} WHERE name=${prior[0].name}`;
      const driftBefore = await snapshot();
      await expect(upgradeSupabase(env)).rejects.toThrow();
      expect(await snapshot()).toEqual(driftBefore);
      await sql`UPDATE public.quietpress_migrations SET checksum=${prior[0].checksum} WHERE name=${prior[0].name}`;
      await sql`INSERT INTO public.quietpress_migrations VALUES('unknown-fixture.sql',${"f".repeat(64)},'2026-12-01')`;
      await expect(upgradeSupabase(env)).rejects.toThrow();
      await sql`DELETE FROM public.quietpress_migrations WHERE name='unknown-fixture.sql'`;

      const verifyTarget = vi.fn(async (id: string | null) => {
        expect(id).toBe(owner);
      });
      await upgradeSupabase(env, verifyTarget);
      expect(verifyTarget).toHaveBeenCalled();
      const originalColumns = Object.fromEntries(
        Object.entries(before.columns).filter(
          ([name]) => name !== "public.quietpress_migrations",
        ),
      );
      const after = await snapshot(originalColumns);
      for (const [table, hash] of Object.entries(after.hashes))
        expect(hash, table).toEqual(before.hashes[table]);
      expect(
        (
          await sql`SELECT content_version FROM public.posts WHERE id=${article}`
        )[0].content_version,
      ).toMatch(/^[0-9a-f-]{36}$/);
      expect(await sql`SELECT count(*)::int AS n FROM auth.users`).toEqual([
        { n: 1 },
      ]);
      const ledger =
        await sql`SELECT name,checksum FROM public.quietpress_migrations ORDER BY name`;
      expect(ledger).toEqual(
        migrations.map(({ name, checksum }) => ({ name, checksum })),
      );
      expect(await inspectSupabaseMigrations(env)).toMatchObject({
        state: "current",
        checksums: "verified",
        pending: [],
      });
      const upgraded = await snapshot();
      await upgradeSupabase(env, verifyTarget);
      expect(await snapshot()).toEqual(upgraded);
    }, 30000);
  },
);
