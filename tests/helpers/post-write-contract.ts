import { createHash, randomUUID } from "node:crypto";
import { expect } from "vitest";
import { executeD1Rpc } from "@/lib/db/d1/rpc";
import type { PostWriteResult } from "@/lib/db/d1/post-write";
import type { SqlDialect } from "@/lib/db/d1/dialect";
import type { D1Executor } from "@/lib/db/d1/transport";

/** The same behavioral contract runs on SQLite, native PostgreSQL and real D1. */
export async function verifyPostWriteContract(
  db: D1Executor,
  owner: string,
  dialect: SqlDialect,
) {
  const id = randomUUID(),
    tag = randomUUID();
  await db.query(
    "INSERT INTO tags(id,name,slug) VALUES(?,'Write contract',?)",
    [tag, tag],
  );
  const hash = (value: unknown) =>
    createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const run = (args: Record<string, unknown>) =>
    executeD1Rpc(
      db,
      "admin",
      owner,
      "quietpress_save_post_v2",
      args,
      dialect,
    ) as Promise<PostWriteResult>;
  const receipt = (
    requestId: string,
    requestHash: string,
    editorId = owner,
    actor = owner,
  ) =>
    executeD1Rpc(
      db,
      "admin",
      actor,
      "quietpress_post_write_receipt",
      { editor_id: editorId, request_id: requestId, request_hash: requestHash },
      dialect,
    );
  const create = {
    post_id: id,
    request_id: id,
    request_hash: hash(id),
    expected_version: null,
    editor_id: owner,
    is_new: true,
    tag_ids: [tag],
    post_fields: {
      title: "Original",
      slug: id,
      content_markdown: "Body",
      status: "published",
    },
  };
  expect(await receipt(id, create.request_hash)).toBeNull();
  const first = await run(create);
  expect(first).toMatchObject({ ok: true, postId: id, replayed: false });
  if (!first.ok) throw new Error("Creation failed");
  expect(first.contentVersion).toMatch(/^[0-9a-f-]{36}$/);
  expect(await receipt(id.toUpperCase(), create.request_hash)).toEqual({
    ...first,
    replayed: true,
  });
  expect(await receipt(id, hash("different"))).toEqual({
    ok: false,
    code: "REQUEST_ID_REUSED",
  });
  await expect(receipt(id, create.request_hash, randomUUID())).rejects.toThrow(
    "Unauthorized editor",
  );
  const other = randomUUID();
  expect(await receipt(id, create.request_hash, other, other)).toBeNull();
  await expect(
    executeD1Rpc(
      db,
      "public",
      undefined,
      "quietpress_post_write_receipt",
      { editor_id: owner, request_id: id, request_hash: create.request_hash },
      dialect,
    ),
  ).rejects.toThrow("Unauthorized");
  // Simulate a committed request whose HTTP response was lost, then two retries.
  const retries = await Promise.all([run(create), run(create)]);
  expect(retries).toEqual([
    { ...first, replayed: true },
    { ...first, replayed: true },
  ]);
  expect(
    await db.query("SELECT count(*) AS n FROM post_revisions WHERE post_id=?", [
      id,
    ]),
  ).toEqual([{ n: 1 }]);
  expect(
    await run({
      ...create,
      request_hash: hash("changed"),
      post_fields: { ...create.post_fields, title: "Must not win" },
    }),
  ).toEqual({ ok: false, code: "REQUEST_ID_REUSED" });

  await executeD1Rpc(
    db,
    "public",
    undefined,
    "increment_post_views",
    { post_id: id },
    dialect,
  );
  await db.query(
    "UPDATE posts SET updated_at='2026-01-01T00:00:00.000Z' WHERE id=?",
    [id],
  );
  expect(
    (await db.query("SELECT content_version FROM posts WHERE id=?", [id]))[0]
      .content_version,
  ).toBe(first.contentVersion);
  const update = (title: string, version = first.contentVersion) => ({
    ...create,
    is_new: false,
    request_id: randomUUID(),
    request_hash: hash(title),
    expected_version: version,
    tag_ids: null,
    post_fields: { title },
  });
  const competing = await Promise.all([
    run(update("First writer")),
    run(update("Second writer")),
  ]);
  expect(competing.filter((result) => result.ok)).toHaveLength(1);
  expect(competing.filter((result) => !result.ok)).toEqual([
    { ok: false, code: "POST_CONFLICT" },
  ]);
  const [current] = await db.query(
    "SELECT content_version,title,slug FROM posts WHERE id=?",
    [id],
  );
  expect(current.content_version).not.toBe(first.contentVersion);
  const perform = (operation: string, version: unknown) =>
    executeD1Rpc(
      db,
      "admin",
      owner,
      "quietpress_mutate_selected_posts",
      { targets: { [id]: version }, operation },
      dialect,
    );
  expect(await perform("delete", first.contentVersion)).toEqual([
    { id, outcome: "conflict" },
  ]);
  expect(await perform("archived", first.contentVersion)).toEqual([
    { id, outcome: "conflict" },
  ]);
  expect(await perform("published", current.content_version)).toEqual([
    { id, outcome: "unchanged" },
  ]);
  const failed = {
    ...update("Invalid tag", String(current.content_version)),
    tag_ids: [randomUUID()],
    post_fields: { title: "Invalid tag", slug: randomUUID() },
  };
  await expect(run(failed)).rejects.toThrow();
  expect(
    await db.query("SELECT content_version,title,slug FROM posts WHERE id=?", [
      id,
    ]),
  ).toEqual([current]);
  expect(
    await db.query(
      "SELECT request_id FROM post_write_operations WHERE request_id=?",
      [failed.request_id],
    ),
  ).toEqual([]);
  expect(
    await db.query("SELECT id FROM post_slug_redirects WHERE post_id=?", [id]),
  ).toEqual([]);
  expect(
    await db.query("SELECT count(*) AS n FROM post_revisions WHERE post_id=?", [
      id,
    ]),
  ).toEqual([{ n: 2 }]);
  expect(
    await db.query("SELECT tag_id FROM post_tags WHERE post_id=?", [id]),
  ).toEqual([{ tag_id: tag }]);

  await db.query("DELETE FROM post_tags WHERE post_id=?", [id]);
  const [afterTags] = await db.query(
    "SELECT content_version FROM posts WHERE id=?",
    [id],
  );
  expect(afterTags.content_version).not.toBe(current.content_version);
  expect(await perform("archived", afterTags.content_version)).toEqual([
    { id, slug: id, outcome: "changed" },
  ]);
  expect(
    (await db.query("SELECT content_version FROM posts WHERE id=?", [id]))[0]
      .content_version,
  ).not.toBe(afterTags.content_version);
  // Receipts survive content edits and deletion, preserving the original acknowledged result.
  expect(await run(create)).toEqual({ ...first, replayed: true });
  const [archived] = await db.query(
    "SELECT content_version FROM posts WHERE id=?",
    [id],
  );
  expect(await perform("delete", archived.content_version)).toEqual([
    { id, slug: id, outcome: "changed" },
  ]);
  expect(await perform("delete", archived.content_version)).toEqual([
    { id, outcome: "missing" },
  ]);
  expect(await receipt(id, create.request_hash)).toEqual({
    ...first,
    replayed: true,
  });
  expect(await run(create)).toEqual({ ...first, replayed: true });
  expect(await db.query("SELECT id FROM posts WHERE id=?", [id])).toEqual([]);
  expect(
    await run(update("Deleted", String(afterTags.content_version))),
  ).toEqual({ ok: false, code: "POST_NOT_FOUND" });
  await expect(
    executeD1Rpc(
      db,
      "public",
      undefined,
      "quietpress_save_post_v2",
      create,
      dialect,
    ),
  ).rejects.toThrow("Unauthorized");
}
