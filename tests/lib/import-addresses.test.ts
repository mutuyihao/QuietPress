import { randomUUID } from "node:crypto";
import { it, expect } from "vitest";
import { createD1DataClient } from "@/lib/db/d1/client";
import { createMigrationPreview } from "@/lib/migration/preview";
import { createQuietPressExport } from "@/lib/migration/export";
import { importQuietPressPackage } from "@/lib/migration/import";
import { openTestD1 } from "../helpers/d1";

it.each([true, false])(
  "reserves the package addresses and previous URLs during import (reversed = %s)",
  async (reversed) => {
    const { db, sqlite } = await openTestD1();
    try {
      const editorId = randomUUID();
      await db.query(
        "INSERT INTO d1_owner(singleton,id,email,password_hash,created_at) VALUES(1,?,'fixture@example.test','hash','2026-01-01')",
        [editorId],
      );
      const client = createD1DataClient(db, "admin", editorId);
      await db.query(
        "INSERT INTO posts(id,title,slug,content_markdown) VALUES('p','Original','one','Body')",
      );
      await db.query(
        "INSERT INTO post_slug_redirects(post_id,slug) VALUES('p','old')",
      );
      await db.query("UPDATE site_settings SET base_url='https://dest.test'");
      const bundle = await createQuietPressExport(client);
      bundle.settings!.base_url = "https://source.test";
      bundle.settings!.site_name = "Imported site";
      const post = bundle.posts[0];
      bundle.posts = [
        { ...post, title: "Copy" },
        { ...post, title: "Reserved", slug: "one-imported" },
        { ...post, title: "Old", slug: "old" },
      ];
      if (reversed) bundle.posts.reverse();
      bundle.meta.counts.posts = 3;
      const preview = await createMigrationPreview(client, bundle);
      expect(preview.conflicts.posts).toHaveLength(2);
      expect(preview.conflicts.posts).toContainEqual(
        expect.objectContaining({ slug: "old", redirect: true }),
      );
      const result = await importQuietPressPackage(
        client,
        bundle,
        {
          importSettings: true,
          importMedia: false,
          postActions: { one: "duplicate", old: "overwrite" },
          tagActions: {},
        },
        undefined,
        { editorId, operationId: randomUUID() },
      );
      expect(result.database).toMatchObject({
        posts_created: 1,
        posts_skipped: 1,
        posts_duplicated: 1,
      });
      expect(
        await db.query("SELECT title,slug FROM posts ORDER BY slug"),
      ).toEqual([
        { title: "Original", slug: "one" },
        { title: "Reserved", slug: "one-imported" },
        { title: "Copy", slug: "one-imported-2" },
      ]);
      expect(
        await db.query("SELECT site_name,base_url FROM site_settings"),
      ).toEqual([
        { site_name: "Imported site", base_url: "https://dest.test" },
      ]);
    } finally {
      sqlite.close();
    }
  },
);
