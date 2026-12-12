import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPostBySlug } from "@/lib/queries";
import {
  getPostCacheTag,
  POST_VISIBILITY_CACHE_TAG,
} from "@/lib/blog/cache-tags";
import {
  revalidatePostContent,
  revalidateTagContent,
  revalidatePostVisibility,
} from "@/lib/blog/revalidation";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  paths: vi.fn(),
  tags: vi.fn(),
  cache: new Map<string, { value: unknown; tags: string[] }>(),
}));
vi.mock("next/cache", () => ({
  unstable_cache:
    (
      callback: (...args: unknown[]) => Promise<unknown>,
      keys: string[],
      options: { tags?: string[] },
    ) =>
    async (...args: unknown[]) => {
      const key = JSON.stringify([keys, args]);
      const hit = mocks.cache.get(key);
      if (hit) return hit.value;
      const value = await callback(...args);
      mocks.cache.set(key, { value, tags: options.tags ?? [] });
      return value;
    },
  revalidatePath: mocks.paths,
  revalidateTag: (tag: string, profile: unknown) => {
    mocks.tags(tag, profile);
    // A "max" policy permits the first stale read. This regression requires
    // immediate expiry, rather than eventually observing a background refresh.
    if (
      !profile ||
      typeof profile !== "object" ||
      !("expire" in profile) ||
      profile.expire !== 0
    )
      return;
    for (const [key, entry] of mocks.cache)
      if (entry.tags.includes(tag)) mocks.cache.delete(key);
  },
}));
vi.mock("@/lib/db/public", () => ({ createPublicDataClient: () => ({}) }));
vi.mock("@/lib/db", () => ({
  createRepositories: () => ({ posts: { getBySlug: mocks.read } }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cache.clear();
});

describe("public article cache invalidation", () => {
  it("immediately replaces prefetched encoded old-slug content after a rename", async () => {
    const oldSlug = "原来的中文标题";
    const encodedOldSlug = encodeURIComponent(oldSlug);
    const before = {
      id: "p",
      slug: oldSlug,
      title: "Old title",
      content_markdown: "Old body",
    };
    mocks.read.mockResolvedValue(before);
    expect(await getPostBySlug(oldSlug)).toEqual(before);
    expect(await getPostBySlug(encodedOldSlug)).toEqual(before);
    const after = {
      ...before,
      slug: "新的中文标题",
      title: "New title",
      content_markdown: "New body",
    };
    mocks.read.mockResolvedValue(after);
    revalidatePostContent(after.slug, oldSlug);
    expect(mocks.tags).toHaveBeenCalledWith("posts", "max");
    expect(mocks.tags).toHaveBeenCalledWith(getPostCacheTag(encodedOldSlug), {
      expire: 0,
    });
    expect(await getPostBySlug(encodedOldSlug)).toEqual(after);
    expect(await getPostBySlug(oldSlug)).toEqual(after);
    expect(mocks.read).toHaveBeenCalledTimes(4);
  });

  it("refreshes warmed article tag names and links immediately after a rename", async () => {
    mocks.read.mockResolvedValue({
      id: "p",
      tags: [{ name: "Old", slug: "old" }],
    });
    await getPostBySlug("article");
    mocks.read.mockResolvedValue({
      id: "p",
      tags: [{ name: "New", slug: "new" }],
    });
    revalidateTagContent("new");
    expect(await getPostBySlug("article")).toMatchObject({
      tags: [{ slug: "new" }],
    });
    expect(mocks.paths).toHaveBeenCalledWith("/tags/[slug]", "page");
  });

  it("invalidates all historical alias lookups immediately when visibility changes", async () => {
    const oldAliases = [
      "first-title",
      "更早的标题",
      encodeURIComponent("更早的标题"),
    ];
    mocks.read.mockResolvedValue({
      id: "p",
      slug: "current-title",
      content_markdown: "Previously public",
    });
    for (const slug of oldAliases) await getPostBySlug(slug);
    mocks.read.mockResolvedValue(null);
    revalidatePostVisibility(["current-title"]);
    expect(mocks.tags).toHaveBeenCalledWith(POST_VISIBILITY_CACHE_TAG, {
      expire: 0,
    });
    expect(mocks.tags).toHaveBeenCalledWith("posts", { expire: 0 });
    for (const slug of oldAliases) expect(await getPostBySlug(slug)).toBeNull();
    expect(mocks.read).toHaveBeenCalledTimes(6);
  });

  it("does not reuse persisted article cache entries with the old raw-slug tag scheme", async () => {
    const slug = encodeURIComponent("旧缓存中文文章");
    mocks.cache.set(JSON.stringify([["published-post-by-slug", slug], []]), {
      value: { title: "Stale body" },
      tags: ["old-raw-slug-hash"],
    });
    mocks.read.mockResolvedValue({ title: "Current body" });
    expect(await getPostBySlug(slug)).toEqual({ title: "Current body" });
    expect(mocks.read).toHaveBeenCalledWith(slug);
  });

  it("does not expire unrelated content for an empty visibility change", () => {
    revalidatePostVisibility([]);
    expect(mocks.paths).not.toHaveBeenCalled();
    expect(mocks.tags).not.toHaveBeenCalled();
  });
});
