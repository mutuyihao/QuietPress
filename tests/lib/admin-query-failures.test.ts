import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAdminPostSummary, getAllPostsAdmin } from "@/lib/admin-queries";

const { rpc, from, requireAdmin } = vi.hoisted(() => {
  const rpc = vi.fn(),
    from = vi.fn();
  return {
    rpc,
    from,
    requireAdmin: vi.fn(async () => ({ supabase: { rpc, from } })),
  };
});
vi.mock("@/lib/admin-auth", () => ({ requireAdmin }));

describe("admin query failure reporting", () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });
  it("propagates summary failure without silently replacing it with a partial library", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: "summary unavailable" },
    });
    await expect(getAdminPostSummary()).rejects.toThrow("summary unavailable");
    expect(from).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("rejects incomplete summaries instead of displaying missing metrics as zero", async () => {
    rpc.mockResolvedValue({ data: { totalPosts: 151 }, error: null });
    await expect(getAdminPostSummary()).rejects.toThrow(
      "Invalid admin post summary response",
    );
  });
  it("turns SQLite ranking rows into serializable plain objects and rejects invalid rows", async () => {
    const row = Object.assign(Object.create(null), {
      id: "post",
      title: "Post",
      slug: "post",
      views_count: 10,
    });
    const summary = {
      totalPosts: 1,
      totalViews: 10,
      draftsCount: 0,
      totalTags: 0,
      topPosts: [row],
    };
    rpc.mockResolvedValue({ data: summary, error: null });
    const result = await getAdminPostSummary();
    expect(result.topPosts).toEqual([
      { id: "post", title: "Post", slug: "post", views_count: 10 },
    ]);
    expect(Object.getPrototypeOf(result.topPosts[0])).toBe(Object.prototype);
    rpc.mockResolvedValue({
      data: { ...summary, topPosts: [{ id: "post" }] },
      error: null,
    });
    await expect(getAdminPostSummary()).rejects.toThrow(
      "Invalid admin post summary response",
    );
  });
  it("reports unavailable list queries rather than empty search results", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: "search unavailable" },
    });
    await expect(
      getAllPostsAdmin(2, 50, { query: "Needle", status: "draft" }),
    ).rejects.toThrow("search unavailable");
    expect(rpc).toHaveBeenCalledWith("quietpress_admin_posts", {
      search_query: "Needle",
      filter_status: "draft",
      page_number: 2,
      page_size: 50,
    });
  });
});
