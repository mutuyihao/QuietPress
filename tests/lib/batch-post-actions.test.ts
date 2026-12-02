import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { revalidatePath, revalidateTag } from "next/cache";
import { batchDeletePosts, batchUpdatePosts } from "@/lib/actions";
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

it("expires the actual archived article and its aliases, and skips a repeated archive", async () => {
  expect(
    await batchUpdatePosts(["p", "p", "a", "missing"], "archived"),
  ).toEqual({ success: true, count: 1 });
  expect(revalidatePath).toHaveBeenCalledWith("/posts/live");
  expect(revalidatePath).not.toHaveBeenCalledWith("/posts/old");
  expect(revalidateTag).toHaveBeenCalledWith("posts", { expire: 0 });
  expect(revalidateTag).toHaveBeenCalledWith("post:live", { expire: 0 });
  expect(revalidateTag).toHaveBeenCalledWith(POST_VISIBILITY_CACHE_TAG, {
    expire: 0,
  });
  vi.clearAllMocks();
  expect(await batchUpdatePosts(["p", "a"], "archived")).toEqual({
    success: true,
    count: 0,
  });
  expect(revalidatePath).not.toHaveBeenCalled();
  expect(revalidateTag).not.toHaveBeenCalled();
});

it("returns the real number deleted, including stale and duplicate selections", async () => {
  expect(await batchDeletePosts(["p", "p", "a", "missing"])).toEqual({
    success: true,
    count: 2,
  });
  expect(revalidatePath).toHaveBeenCalledWith("/posts/live");
  expect(revalidatePath).toHaveBeenCalledWith("/posts/old");
  vi.clearAllMocks();
  expect(await batchDeletePosts(["p", "a"])).toEqual({
    success: true,
    count: 0,
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});
