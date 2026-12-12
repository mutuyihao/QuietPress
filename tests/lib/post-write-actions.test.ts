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
  it("rejects an unsupported cover origin before creating a post", async () => {
    const input = form();
    input.set("cover_image_url", "https://example.com/image.jpg");
    expect(await createPost(input)).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });
    expect(await fixture.db.query("SELECT id FROM posts")).toEqual([]);
    input.set("cover_image_url", "https://example.supabase.co/cover.jpg");
    expect(await createPost(input)).toMatchObject({ success: true });
  });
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

it("returns lost tags on confirmed rejection while replay still takes precedence after a tag deletion", async () => {
  const tag = randomUUID();
  const request = form();
  request.append("tags", tag);
  expect(await createPost(request)).toMatchObject({
    success: false,
    code: "TAG_SELECTION_INVALID",
    invalidTagIds: [tag],
  });
  expect(
    await fixture.db.query("SELECT count(*) AS n FROM post_write_operations"),
  ).toEqual([{ n: 0 }]);
  expect(await fixture.db.query("SELECT count(*) AS n FROM posts")).toEqual([
    { n: 0 },
  ]);
  await fixture.db.query(
    "INSERT INTO tags(id,name,slug) VALUES(?,'Old','old')",
    [tag],
  );
  const original = form();
  original.append("tags", tag);
  const created = await createPost(original);
  expect(created.success).toBe(true);
  await fixture.db.query("DELETE FROM tags WHERE id=?", [tag]);
  expect(await createPost(original)).toEqual({ ...created, replayed: true });
});

describe("writer schedules", () => {
  function schedule(value: string) {
    const input = form();
    input.set("status", "scheduled");
    input.set("published_at", value);
    return input;
  }
  it("stores an absolute UTC instant, guards a reschedule and clears on cancellation", async () => {
    const original = schedule("2099-04-16T20:15:00+08:00");
    const created = await createPost(original);
    if (!created.success) throw new Error(created.error);
    const snapshot = () =>
      fixture.db.query("SELECT status,published_at FROM posts");
    expect(await snapshot()).toEqual([
      { status: "scheduled", published_at: "2099-04-16T12:15:00.000Z" },
    ]);
    const reschedule = schedule("2099-05-03T01:00:00.000Z");
    reschedule.set("expected_version", created.contentVersion);
    const changed = await updatePost(created.postId, reschedule);
    if (!changed.success) throw new Error(changed.error);
    expect(changed.contentVersion).not.toBe(created.contentVersion);
    const cancel = form();
    cancel.set("published_at", "");
    cancel.set("expected_version", created.contentVersion);
    expect(await updatePost(created.postId, cancel)).toMatchObject({
      success: false,
      code: "POST_CONFLICT",
    });
    expect(await snapshot()).toEqual([
      { status: "scheduled", published_at: "2099-05-03T01:00:00.000Z" },
    ]);
    cancel.set("request_id", randomUUID());
    cancel.set("expected_version", changed.contentVersion);
    const canceled = await updatePost(created.postId, cancel);
    expect(canceled).toMatchObject({ success: true, replayed: false });
    expect(await updatePost(created.postId, cancel)).toMatchObject({
      success: true,
      replayed: true,
    });
    expect(await snapshot()).toEqual([{ status: "draft", published_at: null }]);
  });
  it("replays expired create and reschedule receipts after cron without rescheduling", async () => {
    const original = schedule("2099-02-01T00:00:00.000Z");
    const created = await createPost(original);
    if (!created.success) throw new Error(created.error);
    const change = schedule("2099-02-02T00:00:00.000Z");
    change.set("expected_version", created.contentVersion);
    const saved = await updatePost(created.postId, change);
    if (!saved.success) throw new Error(saved.error);
    await fixture.db.query("UPDATE posts SET status='published' WHERE id=?", [
      created.postId,
    ]);
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2099-03-01T00:00:00Z"));
    try {
      expect(await createPost(original)).toEqual({
        ...created,
        replayed: true,
      });
      expect(await updatePost(created.postId, change)).toEqual({
        ...saved,
        replayed: true,
      });
      change.set("published_at", "2099-02-03T00:00:00.000Z");
      expect(await updatePost(created.postId, change)).toMatchObject({
        success: false,
        code: "REQUEST_ID_REUSED",
      });
      expect(
        await fixture.db.query("SELECT status,published_at FROM posts"),
      ).toEqual([
        { status: "published", published_at: "2099-02-02T00:00:00.000Z" },
      ]);
      expect(
        await fixture.db.query("SELECT count(*) AS n FROM post_revisions"),
      ).toEqual([{ n: 2 }]);
    } finally {
      clock.mockRestore();
    }
  });
  it("rejects missing, ambiguous, invalid and past dates without writes", async () => {
    for (const time of [
      "",
      "2099-05-01T10:00",
      "2099-02-30T15:00:00Z",
      "2020-01-01T12:00:00Z",
    ]) {
      expect(await createPost(schedule(time))).toMatchObject({
        success: false,
        code: "INVALID_SCHEDULE",
      });
    }
    expect(await fixture.db.query("SELECT id FROM posts")).toEqual([]);
    expect(
      await fixture.db.query("SELECT request_id FROM post_write_operations"),
    ).toEqual([]);
  });
});
