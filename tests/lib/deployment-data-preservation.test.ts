import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authenticateSqlOwner, readOwnerSession } from "@/lib/auth/owner";
import { createD1DataClient } from "@/lib/db/d1/client";
import { initializeD1Schema } from "@/lib/db/d1/schema";
import {
  applyLegacyFixture,
  legacy,
  openEmptySqlite,
} from "../helpers/legacy-upgrade";

describe("deployment migration preserves original populated tables", () => {
  let fixture: ReturnType<typeof openEmptySqlite>;
  let session: string;
  beforeEach(async () => {
    fixture = openEmptySqlite();
    await applyLegacyFixture(fixture.db);
    session = (await authenticateSqlOwner(
      fixture.db,
      legacy.credentials.email,
      legacy.credentials.password,
    ))!;
    expect(session).toBeTruthy();
  });
  afterEach(() => fixture.sqlite.close());

  async function capture(columns?: Record<string, string[]>) {
    const tables =
      columns ??
      Object.fromEntries(
        (
          await fixture.db.query(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
        ).map((row) => [
          String(row.name),
          fixture.sqlite
            .prepare(
              `PRAGMA table_info("${String(row.name).replaceAll('"', '""')}")`,
            )
            .all()
            .map((column) => String(column.name)),
        ]),
      );
    const snapshots: Record<string, { count: number; sha256: string }> = {};
    for (const [table, fields] of Object.entries(tables)) {
      const identifier = (name: string) => `"${name.replaceAll('"', '""')}"`;
      const rows = await fixture.db.query(
        `SELECT ${fields.map(identifier).join(",")} FROM ${identifier(table)}`,
      );
      const canonical = rows.map((row) => JSON.stringify(row)).sort();
      snapshots[table] = {
        count: rows.length,
        sha256: createHash("sha256")
          .update(JSON.stringify(canonical))
          .digest("hex"),
      };
    }
    return { columns: tables, snapshots };
  }

  it("preserves every original column and row, including sessions, comments, revisions, URLs and historical timestamps", async () => {
    const before = await capture();
    const ledger = await fixture.db.query(
      "SELECT * FROM quietpress_schema_migrations ORDER BY version",
    );
    const originalColumns = Object.fromEntries(
      Object.entries(before.columns).filter(
        ([name]) => name !== "quietpress_schema_migrations",
      ),
    );
    await initializeD1Schema(fixture.db);
    const after = await capture(originalColumns);
    for (const [table, snapshot] of Object.entries(after.snapshots))
      expect(snapshot, table).toEqual(before.snapshots[table]);
    expect(
      (
        await fixture.db.query(
          "SELECT * FROM quietpress_schema_migrations ORDER BY version",
        )
      ).slice(0, 2),
    ).toEqual(ledger);
    expect(await readOwnerSession(fixture.db, session)).toMatchObject({
      id: legacy.ownerId,
      email: legacy.credentials.email,
    });
    expect(
      (
        await fixture.db.query("SELECT content_version FROM posts WHERE id=?", [
          legacy.ids.post,
        ])
      )[0].content_version,
    ).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("rolls back version 3 and 4 as one batch when the later migration fails", async () => {
    await fixture.db.query(
      "CREATE TABLE import_operations(legacy_marker TEXT NOT NULL)",
    );
    await fixture.db.query(
      "INSERT INTO import_operations VALUES('existing custom data')",
    );
    const before = await capture();
    const schema = await fixture.db.query(
      "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
    );
    await expect(initializeD1Schema(fixture.db)).rejects.toThrow(
      /import_operations.*already exists/,
    );
    expect((await capture()).snapshots).toEqual(before.snapshots);
    expect(
      await fixture.db.query(
        "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
      ),
    ).toEqual(schema);
    expect(await readOwnerSession(fixture.db, session)).toMatchObject({
      id: legacy.ownerId,
    });
  });

  it("retains committed write/import receipts and all data when the current migration is rerun", async () => {
    await initializeD1Schema(fixture.db);
    const admin = createD1DataClient(fixture.db, "admin", legacy.ownerId);
    const [post] = await fixture.db.query(
      "SELECT content_version FROM posts WHERE id=?",
      [legacy.ids.post],
    );
    const hash = createHash("sha256")
      .update("isolated deployment receipt")
      .digest("hex");
    expect(
      await admin.rpc("quietpress_save_post_v2", {
        post_id: legacy.ids.post,
        post_fields: { title: legacy.expectedPost.title },
        tag_ids: null,
        editor_id: legacy.ownerId,
        is_new: false,
        request_id: randomUUID(),
        request_hash: hash,
        expected_version: post.content_version,
      }),
    ).toMatchObject({ error: null, data: { ok: true } });
    expect(
      await admin.rpc("quietpress_import_v2", {
        payload: {
          meta: {
            app: "quietpress",
            version: 1,
            exported_at: "2026-01-01T00:00:00.000Z",
            source_url: null,
            counts: { posts: 0, tags: 0, media: 0 },
          },
          settings: null,
          tags: [],
          posts: [],
          media: [],
        },
        choices: {},
        import_settings: false,
        editor_id: legacy.ownerId,
        operation_id: randomUUID(),
        request_hash: hash,
        attempt_id: randomUUID(),
        media_result: { uploaded: [], failed: [], skipped: [] },
        media_provider: null,
      }),
    ).toMatchObject({ error: null, data: { replayed: false } });
    const before = await capture();
    expect(before.snapshots.post_write_operations.count).toBe(1);
    expect(before.snapshots.import_operations.count).toBe(1);
    await initializeD1Schema(fixture.db);
    expect(await capture()).toEqual(before);
  });
});
