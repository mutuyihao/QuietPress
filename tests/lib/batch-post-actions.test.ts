import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { revalidatePath, revalidateTag } from "next/cache";
import {
  batchDeletePosts,
  batchUpdatePosts,
  updatePost,
  deletePost,
} from "@/lib/actions";
import { createD1DataClient } from "@/lib/db/d1";
import { POST_VISIBILITY_CACHE_TAG } from "@/lib/blog/cache-tags";
import { openTestD1 } from "../helpers/d1";

const authenticate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({ requireAdmin: authenticate }));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));
vi.mock("@/lib/audit-log", () => ({ logAdminAction: vi.fn() }));

let fixture: Awaited<ReturnType<typeof openTestD1>>;
beforeEach(async () => {
  fixture = await openTestD1();
  const db = createD1DataClient(fixture.db, "admin", "owner");
  authenticate.mockResolvedValue({ supabase: db, user: { id: "owner" } });
  await db.from("posts").insert([
    {
      id: "p",
      slug: "live",
      title: "Live",
      status: "published",
      published_at: "2020-01-01T00:00:00Z",
      content_markdown: "Live",
    },
    {
      id: "a",
      slug: "old",
      title: "Archived",
      status: "archived",
      content_markdown: "Old",
    },
  ]);
});
afterEach(() => fixture.sqlite.close());

it("keeps the database publication state when an editor changes only the article text", async () => {
  await fixture.db.query(
    "INSERT INTO d1_owner (singleton,id,email,password_hash,created_at) VALUES (1,'owner','owner@example.test','hash','2020-01-01')",
  );
  const form = new FormData();
  form.set("title", "Live");
  form.set("content_markdown", "Edited before publication");
  for (const field of [
    "excerpt",
    "cover_image_url",
    "seo_title",
    "seo_description",
    "canonical_url",
  ]) {
    form.set(field, "");
  }
  const scheduledAt = "2020-01-02T09:00:00.000Z";
  const readPost = () =>
    fixture.db.query(
      "SELECT status, published_at, content_markdown FROM posts WHERE id='p'",
    );
  const refreshVersion = async () => {
    const [post] = await fixture.db.query(
      "SELECT content_version FROM posts WHERE id='p'",
    );
    form.set("request_id", randomUUID());
    form.set("expected_version", String(post.content_version));
  };
  await fixture.db.query(
    "UPDATE posts SET status='scheduled', published_at=? WHERE id='p'",
    [scheduledAt],
  );
  await refreshVersion();
  expect(await updatePost("p", form)).toMatchObject({ success: true });
  expect(await readPost()).toEqual([
    {
      status: "scheduled",
      published_at: scheduledAt,
      content_markdown: "Edited before publication",
    },
  ]);

  // The scheduled publisher runs while the same editor is still open.
  await fixture.db.query("UPDATE posts SET status='published' WHERE id='p'");
  form.set("content_markdown", "Edited after publication");
  form.set("request_id", randomUUID());
  expect(await updatePost("p", form)).toMatchObject({
    success: false,
    code: "POST_CONFLICT",
  });
  await refreshVersion();
  expect(await updatePost("p", form)).toMatchObject({ success: true });
  expect(await readPost()).toEqual([
    {
      status: "published",
      published_at: scheduledAt,
      content_markdown: "Edited after publication",
    },
  ]);

  form.set("status", "draft");
  await refreshVersion();
  expect(await updatePost("p", form)).toMatchObject({ success: true });
  expect((await readPost())[0].status).toBe("draft");
});

async function selectPost(id: string) {
  const [post] = await fixture.db.query(
    "SELECT content_version FROM posts WHERE id=?",
    [id],
  );
  return { id, expectedVersion: String(post.content_version) };
}
const missing = { id: "missing", expectedVersion: randomUUID() };
it("expires the actual archived article and its aliases, and skips a repeated archive", async () => {
  const [p, a] = await Promise.all([selectPost("p"), selectPost("a")]);
  expect(await batchUpdatePosts([p, p, a, missing], "archived")).toEqual({
    success: true,
    count: 1,
    skipped: [{ id: "missing", outcome: "missing" }],
  });
  expect(revalidatePath).toHaveBeenCalledWith("/posts/live");
  expect(revalidatePath).not.toHaveBeenCalledWith("/posts/old");
  expect(revalidateTag).toHaveBeenCalledWith("posts", { expire: 0 });
  expect(revalidateTag).toHaveBeenCalledWith("post:live", { expire: 0 });
  expect(revalidateTag).toHaveBeenCalledWith(POST_VISIBILITY_CACHE_TAG, {
    expire: 0,
  });
  vi.clearAllMocks();
  expect(
    await batchUpdatePosts([await selectPost("p"), a], "archived"),
  ).toEqual({
    success: true,
    count: 0,
    skipped: [],
  });
  expect(revalidatePath).not.toHaveBeenCalled();
  expect(revalidateTag).not.toHaveBeenCalled();
});

it("returns the real number deleted, including stale and duplicate selections", async () => {
  const [p, a] = await Promise.all([selectPost("p"), selectPost("a")]);
  expect(await batchDeletePosts([p, p, a, missing])).toEqual({
    skipped: [{ id: "missing", outcome: "missing" }],
    success: true,
    count: 2,
  });
  expect(revalidatePath).toHaveBeenCalledWith("/posts/live");
  expect(revalidatePath).toHaveBeenCalledWith("/posts/old");
  vi.clearAllMocks();
  expect(await batchDeletePosts([p, a])).toEqual({
    skipped: [
      { id: "p", outcome: "missing" },
      { id: "a", outcome: "missing" },
    ],
    success: true,
    count: 0,
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it("skips changed rows for publish and deletion while preserving revisions", async () => {
  const [stale, unchanged] = await Promise.all([
    selectPost("a"),
    selectPost("p"),
  ]);
  await fixture.db.query(
    "INSERT INTO post_revisions(post_id,title,content_markdown) VALUES('a','A','Old')",
  );
  await fixture.db.query(
    "UPDATE posts SET content_markdown='Unreviewed new body' WHERE id='a'",
  );
  await fixture.db.query(
    "UPDATE posts SET views_count=views_count+1 WHERE id='p'",
  );
  expect(await batchUpdatePosts([stale], "published")).toEqual({
    success: true,
    count: 0,
    skipped: [{ id: "a", outcome: "conflict" }],
  });
  expect(await deletePost(stale.id, stale.expectedVersion)).toMatchObject({
    success: false,
    code: "POST_CONFLICT",
  });
  expect(await batchDeletePosts([stale, unchanged])).toEqual({
    success: true,
    count: 1,
    skipped: [{ id: "a", outcome: "conflict" }],
  });
  expect(
    await fixture.db.query("SELECT id,status,content_markdown FROM posts"),
  ).toEqual([
    { id: "a", status: "archived", content_markdown: "Unreviewed new body" },
  ]);
  expect(
    await fixture.db.query("SELECT count(*) n FROM post_revisions"),
  ).toEqual([{ n: 1 }]);
  const fresh = await selectPost("a");
  expect(await batchDeletePosts([fresh, stale])).toMatchObject({
    success: false,
    code: "INVALID_REQUEST",
  });
  expect(await deletePost(fresh.id, fresh.expectedVersion)).toEqual({
    success: true,
  });
  expect(await deletePost(fresh.id, fresh.expectedVersion)).toMatchObject({
    success: false,
    code: "POST_NOT_FOUND",
  });
});
