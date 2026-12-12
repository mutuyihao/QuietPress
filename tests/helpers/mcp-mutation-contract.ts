import { createHash, randomUUID } from "node:crypto";
import { expect } from "vitest";
import { mcpAnalytics, mutateWithReceipt } from "@/lib/db/d1/mcp-mutations";
import type { SqlDialect } from "@/lib/db/d1/dialect";
import type { D1Executor } from "@/lib/db/d1/transport";

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export async function verifyMcpMutationContract(
  db: D1Executor,
  editor: string,
  dialect: SqlDialect,
) {
  const id = randomUUID();
  const [settings] = await db.query(
    "SELECT site_name,comments_enabled,social_links FROM site_settings WHERE id='main'",
  );
  const [post] = await db.query(
    "INSERT INTO posts(id,title,slug,content_markdown,status,published_at) VALUES(?,'Retried',?,'Text','archived','2020-01-01T00:00:00.000Z') RETURNING id",
    [id, id],
  );
  expect(post.id).toBe(id);
  const invoke = (command: Record<string, unknown>, key = randomUUID()) =>
    mutateWithReceipt(
      db,
      {
        operation_id: digest(key),
        request_hash: digest(JSON.stringify(command)),
        command,
      },
      editor,
      dialect,
    );
  const publish = { action: "publish_post", id };
  const key = randomUUID();
  const receipts = await Promise.all([
    invoke(publish, key),
    invoke(publish, key),
  ]);
  expect(receipts.map((r) => r.replayed).sort()).toEqual([false, true]);
  const receipt = receipts.find((r) => r.replayed === false)!;
  expect(receipt.content_version).toBeTruthy();
  expect(
    (await db.query("SELECT published_at FROM posts WHERE id=?", [id]))[0]
      .published_at,
  ).not.toBe("2020-01-01T00:00:00.000Z");
  const archived = await invoke({
    action: "archive_post",
    id,
    expected_version: receipt.content_version,
  });
  expect(archived.content_version).not.toBe(receipt.content_version);
  expect(await invoke(publish, key)).toEqual({ ...receipt, replayed: true });
  expect(await invoke({ ...publish, id: randomUUID() }, key)).toEqual({
    code: "REQUEST_ID_REUSED",
  });
  expect(
    await invoke({
      action: "delete_post",
      id,
      expected_version: receipt.content_version,
    }),
  ).toEqual({ code: "POST_CONFLICT" });
  expect(
    await db.query("SELECT status,content_version FROM posts WHERE id=?", [id]),
  ).toEqual([
    { status: "archived", content_version: archived.content_version },
  ]);
  const command = {
    action: "update_site_settings",
    patch: {
      site_name: "Original",
      comments_enabled: false,
      social_links: { x: "href" },
    },
  };
  const editKey = randomUUID();
  expect(await invoke(command, editKey)).toMatchObject({ replayed: false });
  await invoke({
    action: "update_site_settings",
    patch: { site_name: "Later" },
  });
  expect(await invoke(command, editKey)).toMatchObject({ replayed: true });
  expect(
    await db.query(
      "SELECT site_name,comments_enabled FROM site_settings WHERE id='main'",
    ),
  ).toEqual([{ site_name: "Later", comments_enabled: 0 }]);
  expect((await mcpAnalytics(db)).archived).toBeGreaterThanOrEqual(1);
  await db.query(
    "UPDATE site_settings SET site_name=?,comments_enabled=?,social_links=? WHERE id='main'",
    [settings.site_name, settings.comments_enabled, settings.social_links],
  );
  const deletion = {
    action: "delete_post",
    id,
    expected_version: archived.content_version,
  };
  const deleteKey = randomUUID();
  expect(await invoke(deletion, deleteKey)).toMatchObject({ replayed: false });
  expect(await invoke(deletion, deleteKey)).toMatchObject({ replayed: true });
  expect(await db.query("SELECT id FROM posts WHERE id=?", [id])).toEqual([]);
}
