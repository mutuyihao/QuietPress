import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPost, updatePost } from "@/lib/actions";
import { createD1DataClient } from "@/lib/db/d1/client";
import { openTestD1 } from "../helpers/d1";

const authenticate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({ requireAdmin: authenticate }));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));
vi.mock("@/lib/audit-log", () => ({ logAdminAction: vi.fn() }));

let fixture: Awaited<ReturnType<typeof openTestD1>>;
let client: ReturnType<typeof createD1DataClient>;
const owner = "11111111-1111-4111-8111-111111111111";
beforeEach(async () => {
  fixture = await openTestD1();
  await fixture.db.query(
    "INSERT INTO d1_owner(singleton,id,email,password_hash,created_at) VALUES(1,?,'writer@example.test','fixture','2026-01-01')",
    [owner],
  );
  await fixture.db.query(
    "INSERT INTO admin_profiles(user_id,email) VALUES(?,'writer@example.test')",
    [owner],
  );
  client = createD1DataClient(fixture.db, "admin", owner);
  authenticate.mockResolvedValue({ supabase: client, user: { id: owner } });
});
afterEach(() => fixture.sqlite.close());

function form(requestId = randomUUID()) {
  const data = new FormData();
  data.set("request_id", requestId);
  data.set("title", "Reliable article");
  data.set("content_markdown", "Original content");
  data.set("status", "draft");
  for (const key of [
    "excerpt",
    "cover_image_url",
    "seo_title",
    "seo_description",
    "canonical_url",
  ])
    data.set(key, "");
  return data;
}

describe("author save protocol", () => {
  it("replays an acknowledged-lost creation without duplicating content or revisions", async () => {
    const request = form();
    const rpc = client.rpc.bind(client);
    let loseResponse = true;
    client.rpc = (async (name: string, args: Record<string, unknown>) => {
      const result = await rpc(name, args);
      if (name === "quietpress_save_post_v2" && !result.error && loseResponse) {
        loseResponse = false;
        return {
          data: null,
          error: { code: "08006", message: "Response lost after commit" },
        };
      }
      return result;
    }) as unknown as typeof client.rpc;
    expect(await createPost(request)).toMatchObject({ success: false });
    const saved = await createPost(request);
    expect(saved).toMatchObject({
      success: true,
      postId: request.get("request_id"),
      replayed: true,
    });
    expect(await fixture.db.query("SELECT count(*) AS n FROM posts")).toEqual([
      { n: 1 },
    ]);
    expect(
      await fixture.db.query("SELECT count(*) AS n FROM post_revisions"),
    ).toEqual([{ n: 1 }]);
    request.set("content_markdown", "Different payload with the same key");
    expect(await createPost(request)).toMatchObject({
      success: false,
      code: "REQUEST_ID_REUSED",
    });
  });

  it("rejects a stale editor without changing the winning edit, and allows a checked new version", async () => {
    const created = await createPost(form());
    expect(created.success).toBe(true);
    if (!created.success) throw new Error(created.error);
    const first = form();
    first.set("expected_version", created.contentVersion);
    first.set("content_markdown", "Saved in first tab");
    const saved = await updatePost(created.postId, first);
    expect(saved.success).toBe(true);
    if (!saved.success) throw new Error(saved.error);
    const stale = form();
    stale.set("expected_version", created.contentVersion);
    stale.set("content_markdown", "Unsaved second tab text");
    expect(await updatePost(created.postId, stale)).toMatchObject({
      success: false,
      code: "POST_CONFLICT",
    });
    expect(
      (await fixture.db.query("SELECT content_markdown FROM posts"))[0]
        .content_markdown,
    ).toBe("Saved in first tab");
    stale.set("request_id", randomUUID());
    stale.set("expected_version", saved.contentVersion);
    expect(await updatePost(created.postId, stale)).toMatchObject({
      success: true,
    });
    expect(
      (await fixture.db.query("SELECT content_markdown FROM posts"))[0]
        .content_markdown,
    ).toBe("Unsaved second tab text");
  });

  it("requires a request identity and loaded version before changing an article", async () => {
    const invalid = form();
    invalid.delete("request_id");
    expect(await createPost(invalid)).toMatchObject({
      success: false,
      code: "INVALID_REQUEST",
    });
    expect(await updatePost(randomUUID(), form())).toMatchObject({
      success: false,
      code: "INVALID_REQUEST",
    });
    expect(await fixture.db.query("SELECT count(*) AS n FROM posts")).toEqual([
      { n: 0 },
    ]);
  });

  it("replays an earlier update receipt even if the article was subsequently deleted", async () => {
    const created = await createPost(form());
    if (!created.success) throw new Error(created.error);
    const edit = form();
    edit.set("expected_version", created.contentVersion);
    edit.set("content_markdown", "Acknowledged content");
    const saved = await updatePost(created.postId, edit);
    expect(saved.success).toBe(true);
    await fixture.db.query("DELETE FROM posts WHERE id=?", [created.postId]);
    expect(await updatePost(created.postId, edit)).toEqual({
      ...saved,
      replayed: true,
    });
    expect(await fixture.db.query("SELECT count(*) AS n FROM posts")).toEqual([
      { n: 0 },
    ]);
  });
});
