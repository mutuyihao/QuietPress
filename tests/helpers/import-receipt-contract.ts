import { createHash, randomUUID } from "node:crypto";
import { expect } from "vitest";
import { executeD1Rpc } from "@/lib/db/d1/rpc";
import type { ImportReceiptResult } from "@/lib/db/d1/import-receipts";
import type { D1Executor } from "@/lib/db/d1/transport";
import type { SqlDialect } from "@/lib/db/d1/dialect";
import type { QuietPressExportV1 } from "@/lib/migration/types";

export function importFixture(slug = randomUUID()): QuietPressExportV1 {
  return {
    meta: {
      app: "quietpress",
      version: 1,
      exported_at: "2026-01-01T00:00:00Z",
      source_url: null,
      counts: { posts: 1, tags: 1, media: 0 },
    },
    settings: null,
    tags: [{ name: "Import tag", slug, created_at: null }],
    media: [],
    posts: [
      {
        title: "Imported",
        slug,
        excerpt: null,
        content_markdown: "Body",
        cover_image_url: null,
        status: "draft",
        seo_title: null,
        seo_description: null,
        canonical_url: null,
        noindex: false,
        reading_time_minutes: 1,
        views_count: 0,
        published_at: null,
        created_at: null,
        updated_at: null,
        tag_slugs: [slug],
      },
    ],
  };
}

export async function verifyImportReceiptContract(
  db: D1Executor,
  owner: string,
  dialect: SqlDialect,
) {
  const slug = randomUUID();
  const payload = importFixture(slug);
  const hash = (input: unknown) =>
    createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const media = {
    uploaded: [
      {
        originalUrl: "https://source.example/image.png",
        importedUrl: "https://target.example/one.png",
        path: "one.png",
      },
    ],
    failed: [],
    skipped: [],
  };
  const command = (action = "skip") => ({
    payload,
    choices: {
      postConflicts: { [slug]: action },
      tagConflicts: { [slug]: "overwrite" },
    },
    import_settings: false,
    editor_id: owner,
    operation_id: randomUUID(),
    request_hash: hash([payload, action]),
    attempt_id: randomUUID(),
    media_result: media,
    media_provider: "local",
  });
  const run = (args: Record<string, unknown>, client = db) =>
    executeD1Rpc(
      client,
      "admin",
      owner,
      "quietpress_import_v2",
      args,
      dialect,
    ) as Promise<ImportReceiptResult>;
  const receipt = (args: Record<string, unknown>) =>
    executeD1Rpc(
      db,
      "admin",
      owner,
      "quietpress_import_receipt",
      args,
      dialect,
    );
  const firstCommand = command();
  expect(await receipt(firstCommand)).toBeNull();
  const first = await run(firstCommand);
  expect(first).toMatchObject({
    operationId: firstCommand.operation_id,
    attemptId: firstCommand.attempt_id,
    replayed: false,
    result: {
      database: {
        settings_imported: false,
        posts_created: 1,
        tags_created: 1,
        tags_reused: 0,
        tags_updated: 0,
        posts_overwritten: 0,
        posts_skipped: 0,
        posts_duplicated: 0,
      },
      media,
    },
  });
  expect(
    await receipt({
      ...firstCommand,
      operation_id: firstCommand.operation_id.toUpperCase(),
    }),
  ).toEqual({ ...first, replayed: true });
  expect(await run({ ...firstCommand, attempt_id: randomUUID() })).toEqual({
    ...first,
    replayed: true,
  });
  expect(
    await run({ ...firstCommand, request_hash: hash("different") }),
  ).toEqual({ code: "IMPORT_REQUEST_REUSED" });
  expect(
    await receipt({ ...firstCommand, request_hash: hash("different") }),
  ).toEqual({ code: "IMPORT_REQUEST_REUSED" });
  await expect(
    receipt({ ...firstCommand, editor_id: randomUUID() }),
  ).rejects.toThrow("Unauthorized editor");
  await expect(
    executeD1Rpc(
      db,
      "public",
      undefined,
      "quietpress_import_receipt",
      firstCommand,
      dialect,
    ),
  ).rejects.toThrow("Unauthorized");
  const other = randomUUID();
  expect(
    await executeD1Rpc(
      db,
      "admin",
      other,
      "quietpress_import_receipt",
      { ...firstCommand, editor_id: other },
      dialect,
    ),
  ).toBeNull();

  const duplicate = command("duplicate");
  const concurrent = await Promise.all([
    run(duplicate),
    run({
      ...duplicate,
      attempt_id: randomUUID(),
      media_result: {
        ...media,
        uploaded: [{ ...media.uploaded[0], path: "loser.png" }],
      },
    }),
  ]);
  expect(
    concurrent.filter((value) => "replayed" in value && !value.replayed),
  ).toHaveLength(1);
  expect(
    concurrent.filter((value) => "replayed" in value && value.replayed),
  ).toHaveLength(1);
  expect({ ...concurrent[0], replayed: true }).toEqual({
    ...concurrent[1],
    replayed: true,
  });
  expect(concurrent[0]).toMatchObject({
    result: {
      database: { posts_duplicated: 1, posts_created: 0, tags_reused: 1 },
    },
  });
  expect(
    await db.query("SELECT slug FROM posts WHERE slug IN (?,?) ORDER BY slug", [
      slug,
      `${slug}-imported`,
    ]),
  ).toEqual([{ slug }, { slug: `${slug}-imported` }]);
  expect(await run(command())).toMatchObject({
    result: { database: { posts_skipped: 1, tags_reused: 1 } },
  });
  payload.posts[0].title = "Overwritten";
  payload.tags[0].name = "Renamed";
  expect(await run(command("overwrite"))).toMatchObject({
    result: { database: { posts_overwritten: 1, tags_updated: 1 } },
  });

  const lost = command("duplicate");
  const loseResponse: D1Executor = {
    query: db.query.bind(db),
    batch: async (statements) => {
      await db.batch(statements);
      throw new Error("Response lost after commit");
    },
  };
  const recovered = await run(lost, loseResponse);
  expect(recovered).toMatchObject({
    operationId: lost.operation_id,
    attemptId: lost.attempt_id,
    replayed: true,
    result: { database: { posts_duplicated: 1 } },
  });
  expect(await receipt(lost)).toEqual(recovered);

  // Force failure only after the receipt and earlier tag inserts have happened.
  if (dialect === "postgres") {
    await db.query(
      "CREATE FUNCTION quietpress.reject_import_contract() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.title='Reject receipt contract' THEN RAISE EXCEPTION 'fixture reject' USING ERRCODE='23514'; END IF; RETURN NEW; END $$",
    );
    await db.query(
      "CREATE TRIGGER reject_import_contract BEFORE INSERT ON posts FOR EACH ROW EXECUTE FUNCTION quietpress.reject_import_contract()",
    );
  } else
    await db.query(
      "CREATE TRIGGER reject_import_contract BEFORE INSERT ON posts WHEN NEW.title='Reject receipt contract' BEGIN SELECT RAISE(ABORT,'fixture reject'); END",
    );
  const brokenPayload = importFixture();
  brokenPayload.posts[0].title = "Reject receipt contract";
  const broken = { ...command(), payload: brokenPayload };
  try {
    await expect(run(broken)).rejects.toThrow();
    expect(await receipt(broken)).toBeNull();
    expect(
      await db.query("SELECT slug FROM tags WHERE slug=?", [
        brokenPayload.tags[0].slug,
      ]),
    ).toEqual([]);
  } finally {
    await db.query(
      dialect === "postgres"
        ? "DROP TRIGGER reject_import_contract ON posts"
        : "DROP TRIGGER reject_import_contract",
    );
    if (dialect === "postgres")
      await db.query("DROP FUNCTION quietpress.reject_import_contract()");
  }
  await db.query("DELETE FROM posts WHERE slug=?", [slug]);
  expect(await receipt(firstCommand)).toEqual({ ...first, replayed: true });
}
