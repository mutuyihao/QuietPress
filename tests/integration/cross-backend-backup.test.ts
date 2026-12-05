import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  authenticateSqlOwner,
  provisionSqlOwner,
  readOwnerSession,
} from "@/lib/auth/owner";
import { createBackup, restoreBackup } from "@/lib/backup/archive";
import type { QuietPressBackup } from "@/lib/backup/schema";
import { createRepositories } from "@/lib/db";
import type { DataClient } from "@/lib/db/data-client";
import { createD1DataClient } from "@/lib/db/d1/client";
import { initializeD1Schema } from "@/lib/db/d1/schema";
import type { D1Executor } from "@/lib/db/d1/transport";
import {
  createPostgresDataClient,
  getPostgresExecutor,
  initializePostgresSchema,
} from "@/lib/db/postgres";
import { LocalStorage } from "@/lib/storage/local";
import {
  legacy,
  openEmptySqlite,
  verifyLegacyUpgrade,
} from "../helpers/legacy-upgrade";

const offline = vi.hoisted(() => ({
  download: vi.fn(async () => {
    throw new Error("The original source site is offline");
  }),
}));
vi.mock("@/lib/remote-image", () => ({ fetchRemoteImage: offline.download }));

// Explicitly isolated database only: this suite clears its content tables.
const url = process.env.QUIETPRESS_TEST_CROSS_BACKUP_POSTGRES_URL;
describe.skipIf(!url)(
  "portable backup across SQLite and native PostgreSQL",
  () => {
    let directory: string;
    let pg: ReturnType<typeof getPostgresExecutor>;
    let pgClosed = false;
    beforeAll(async () => {
      directory = await mkdtemp(join(tmpdir(), "quietpress-cross-backup-"));
      pg = getPostgresExecutor(url!);
      await initializePostgresSchema(pg);
      await pg.batch([
        { sql: "DELETE FROM posts" },
        { sql: "DELETE FROM tags" },
        { sql: "DELETE FROM newsletter_subscribers" },
      ]);
    });
    afterAll(async () => {
      if (pg && !pgClosed) await pg.close();
      vi.unstubAllEnvs();
      if (directory) await rm(directory, { recursive: true, force: true });
    });

    async function storageFor(
      name: string,
      siteUrl: string,
      provider: "sqlite" | "postgres",
    ) {
      const path = join(directory, name);
      await mkdir(path, { recursive: true });
      vi.stubEnv("QUIETPRESS_DATA_DIR", path);
      vi.stubEnv(
        "QUIETPRESS_INSTALLATION",
        JSON.stringify({
          provider,
          ipHashSecret: "cross-backup-fixture",
          siteUrl,
          ...(provider === "postgres" ? { connectionString: url } : {}),
        }),
      );
      return { path, storage: new LocalStorage() };
    }

    async function verifyRestored(
      db: D1Executor,
      client: DataClient,
      storage: LocalStorage,
      ownerId: string,
      ownerBefore: Record<string, unknown>[],
      baseUrl: string,
      source: QuietPressBackup,
    ) {
      const files = await storage.listFiles();
      expect(files).toHaveLength(1);
      expect(await storage.readFile(files[0].path, 1024)).toEqual(
        Buffer.from(legacy.image.base64, "base64"),
      );
      const snapshot = await client.rpc("quietpress_export_backup");
      expect(snapshot.error).toBeNull();
      const expected = structuredClone(source.data);
      const sourceUrl = source.files[0].url;
      const remap = (text: string) => text.split(sourceUrl).join(files[0].url);
      expected.settings.base_url = baseUrl;
      expected.settings.about_content = remap(expected.settings.about_content);
      expected.settings.default_og_image_url = remap(
        expected.settings.default_og_image_url!,
      );
      for (const post of expected.posts) {
        post.content_markdown = remap(post.content_markdown);
        post.cover_image_url = remap(post.cover_image_url!);
      }
      for (const revision of expected.post_revisions)
        revision.content_markdown = remap(revision.content_markdown);
      const canonical = (data: unknown) => {
        const parsed = structuredClone(data) as Record<string, unknown>;
        for (const [key, rows] of Object.entries(parsed))
          if (Array.isArray(rows))
            parsed[key] = rows.sort((a, b) =>
              JSON.stringify(a).localeCompare(JSON.stringify(b)),
            );
        return parsed;
      };
      expect(canonical(snapshot.data)).toEqual(canonical(expected));
      expect(
        await db.query(
          "SELECT id,email,password_hash,credential_version FROM d1_owner",
        ),
      ).toEqual(ownerBefore);
      expect(
        await db.query(
          "SELECT base_url,storage_provider FROM site_settings WHERE id='main'",
        ),
      ).toEqual([{ base_url: baseUrl, storage_provider: "local" }]);
      expect(await db.query("SELECT author_id FROM posts")).toEqual([
        { author_id: ownerId },
      ]);
      expect(await db.query("SELECT created_by FROM post_revisions")).toEqual([
        { created_by: ownerId },
      ]);
      expect(
        await db.query("SELECT id,parent_id FROM comments ORDER BY id"),
      ).toEqual([
        { id: legacy.ids.parent, parent_id: null },
        { id: legacy.ids.child, parent_id: legacy.ids.parent },
      ]);
      expect(
        await createRepositories(client).posts.getBySlug("legacy-old-url"),
      ).toMatchObject({
        id: legacy.ids.post,
        slug: "legacy-post",
        title: legacy.expectedPost.title,
      });
      const rendered = JSON.stringify(snapshot.data);
      expect(rendered).not.toContain(sourceUrl);
      expect(rendered).not.toContain("password_hash");
      expect(snapshot.data).not.toHaveProperty("import_operations");
      expect(snapshot.data.posts[0]).not.toHaveProperty("content_version");
    }

    it("restores original images and all relationships through SQLite → PostgreSQL → a new SQLite site while sources are offline", async () => {
      const source = openEmptySqlite(),
        destination = openEmptySqlite();
      let sourceOpen = true;
      try {
        await verifyLegacyUpgrade(source.db);
        const firstStore = await storageFor(
          "source",
          "https://legacy.example.invalid",
          "sqlite",
        );
        const uploaded = await firstStore.storage.upload(
          Buffer.from(legacy.image.base64, "base64"),
          "original.png",
          "image/png",
          "posts",
        );
        expect(uploaded.url).toBe(legacy.image.url);
        const sourceClient = createD1DataClient(
          source.db,
          "admin",
          legacy.ownerId,
        );
        const archive = await createBackup(
          sourceClient,
          async () => firstStore.storage,
        );
        expect(archive.files).toHaveLength(1);
        expect(archive.data.comments).toHaveLength(2);
        expect(archive.data.post_revisions).toHaveLength(1);
        source.sqlite.close();
        sourceOpen = false;
        await rm(firstStore.path, { recursive: true, force: true });

        const pgEmail = "cross-postgres@example.invalid",
          pgPassword = "cross-postgres-fixture-password";
        const pgOwner = await provisionSqlOwner(
          pg,
          pgEmail,
          pgPassword,
          "local",
        );
        const pgBase = "https://postgres-target.example.invalid";
        await pg.query(
          "UPDATE site_settings SET base_url=?,storage_provider='local' WHERE id='main'",
          [pgBase],
        );
        const pgOwnerBefore = await pg.query(
          "SELECT id,email,password_hash,credential_version FROM d1_owner",
        );
        const pgStore = await storageFor("postgres", pgBase, "postgres");
        const pgClient = createPostgresDataClient(pg, "admin", pgOwner);
        expect(
          await restoreBackup(
            pgClient,
            pgOwner,
            archive,
            async () => pgStore.storage,
          ),
        ).toMatchObject({ files: 1 });
        await verifyRestored(
          pg,
          pgClient,
          pgStore.storage,
          pgOwner,
          pgOwnerBefore,
          pgBase,
          archive,
        );
        const pgToken = await authenticateSqlOwner(pg, pgEmail, pgPassword);
        expect(await readOwnerSession(pg, pgToken!)).toMatchObject({
          id: pgOwner,
        });
        const pgArchive = await createBackup(
          pgClient,
          async () => pgStore.storage,
        );
        expect(pgArchive.files[0].sha256).toBe(archive.files[0].sha256);
        expect(pgArchive.files[0].data).toBe(legacy.image.base64);
        await pg.close();
        pgClosed = true;
        await rm(pgStore.path, { recursive: true, force: true });

        await initializeD1Schema(destination.db);
        const sqliteEmail = "cross-sqlite@example.invalid",
          sqlitePassword = "cross-sqlite-fixture-password";
        const sqliteOwner = await provisionSqlOwner(
          destination.db,
          sqliteEmail,
          sqlitePassword,
          "local",
        );
        const sqliteBase = "https://sqlite-target.example.invalid";
        await destination.db.query(
          "UPDATE site_settings SET base_url=?,storage_provider='local' WHERE id='main'",
          [sqliteBase],
        );
        const sqliteOwnerBefore = await destination.db.query(
          "SELECT id,email,password_hash,credential_version FROM d1_owner",
        );
        const sqliteStore = await storageFor(
          "new-sqlite",
          sqliteBase,
          "sqlite",
        );
        const sqliteClient = createD1DataClient(
          destination.db,
          "admin",
          sqliteOwner,
        );
        expect(
          await restoreBackup(
            sqliteClient,
            sqliteOwner,
            pgArchive,
            async () => sqliteStore.storage,
          ),
        ).toMatchObject({ files: 1 });
        await verifyRestored(
          destination.db,
          sqliteClient,
          sqliteStore.storage,
          sqliteOwner,
          sqliteOwnerBefore,
          sqliteBase,
          pgArchive,
        );
        const sqliteToken = await authenticateSqlOwner(
          destination.db,
          sqliteEmail,
          sqlitePassword,
        );
        expect(
          await readOwnerSession(destination.db, sqliteToken!),
        ).toMatchObject({ id: sqliteOwner });
        expect(offline.download).not.toHaveBeenCalled();
      } finally {
        if (sourceOpen) source.sqlite.close();
        destination.sqlite.close();
      }
    }, 30000);
  },
);
