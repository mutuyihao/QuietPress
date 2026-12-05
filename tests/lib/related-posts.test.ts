import { beforeEach, describe, expect, it, vi } from "vitest";
import { getRelatedPosts } from "@/lib/related-posts";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/db/public", () => ({ createPublicDataClient: () => ({ rpc }) }));
vi.mock("next/cache", () => ({ unstable_cache: (read: unknown) => read }));
vi.mock("react", () => ({ cache: (read: unknown) => read }));

describe("related post query failure handling", () => {
  beforeEach(() => rpc.mockReset());
  it("throws database errors instead of returning a cacheable empty recommendation", async () => {
    rpc
      .mockResolvedValueOnce({
        data: null,
        error: { message: "Database unavailable" },
      })
      .mockResolvedValueOnce({ data: [], error: null });
    await expect(getRelatedPosts("post", ["b", "a", "a"], 3)).rejects.toThrow(
      "Database unavailable",
    );
    expect(await getRelatedPosts("post", ["b", "a", "a"], 3)).toEqual([]);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith("quietpress_related_posts", {
      current_post_id: "post",
      tag_ids: ["a", "b"],
      limit_count: 3,
    });
  });
  it("returns a known empty result without querying for an article with no tags", async () => {
    expect(await getRelatedPosts("post", [], 3)).toEqual([]);
    expect(rpc).not.toHaveBeenCalled();
  });
});
