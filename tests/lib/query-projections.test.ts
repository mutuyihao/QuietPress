import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getPostBySlug,
  getPostsByTag,
  getPublishedPosts,
  getRecentPostsByTag,
  getSitemapEntries,
} from "@/lib/queries";
import type { PostSummary, PostWithTags } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  listByTag: vi.fn(),
  listSitemap: vi.fn(),
  getBySlug: vi.fn(),
  installed: vi.fn(() => ({}) as object | null),
  entries: new Map<string, unknown>(),
}));
vi.mock("next/cache", () => ({
  unstable_cache:
    (callback: (...args: unknown[]) => Promise<unknown>, key: string[]) =>
    async (...args: unknown[]) => {
      const cacheKey = JSON.stringify([key, args]);
      if (mocks.entries.has(cacheKey)) return mocks.entries.get(cacheKey);
      const value = await callback(...args);
      mocks.entries.set(cacheKey, value);
      return value;
    },
}));
vi.mock("@/lib/install/config", () => ({
  getInstallationConfig: mocks.installed,
}));
vi.mock("@/lib/db/public", () => ({ createPublicDataClient: () => ({}) }));
vi.mock("@/lib/db", () => ({
  createRepositories: () => ({
    posts: {
      list: mocks.list,
      listByTag: mocks.listByTag,
      listSitemap: mocks.listSitemap,
      getBySlug: mocks.getBySlug,
    },
  }),
}));

const summary: PostSummary = {
  id: "post",
  title: "Summary title",
  slug: "summary-title",
  excerpt: "Visible excerpt",
  status: "published",
  reading_time_minutes: 3,
  views_count: 20,
  published_at: "2026-12-01T00:00:00Z",
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-05T00:00:00Z",
  tags: [{ id: "tag", name: "Writing", slug: "writing" }],
};
const detail: PostWithTags = {
  ...summary,
  content_markdown: "Full article body",
  cover_image_url: null,
  seo_title: null,
  seo_description: null,
  canonical_url: null,
  noindex: false,
  author_id: null,
  tags: summary.tags.map((tag) => ({
    ...tag,
    created_at: "2026-12-01T00:00:00Z",
  })),
};
const page = {
  items: [summary],
  total: 1,
  page: 1,
  pageSize: 10,
  totalPages: 1,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.entries.clear();
  mocks.installed.mockReturnValue({});
  mocks.list.mockResolvedValue(page);
  mocks.listByTag.mockResolvedValue(page);
  mocks.listSitemap.mockResolvedValue([
    { slug: summary.slug, updated_at: summary.updated_at },
  ]);
  mocks.getBySlug.mockResolvedValue(detail);
});

describe("public query data projections", () => {
  it("does not reuse old full-body list and tag caches", async () => {
    const oldPage = { ...page, items: [detail] };
    mocks.entries.set(JSON.stringify([["published-posts"], [1, 10]]), oldPage);
    mocks.entries.set(
      JSON.stringify([["posts-by-tag-pages"], ["writing", 1, 10]]),
      oldPage,
    );
    mocks.entries.set(JSON.stringify([["recent-posts-by-tag"], ["writing"]]), [
      detail,
    ]);
    const published = await getPublishedPosts(1, 10);
    const tagged = await getPostsByTag("writing", 1, 10);
    const recent = await getRecentPostsByTag("writing");
    expect(published.items).toEqual([summary]);
    expect(tagged.items).toEqual([summary]);
    expect(recent).toEqual([summary]);
    expect(published.items[0]).not.toHaveProperty("content_markdown");
    expect(mocks.list).toHaveBeenCalledWith(1, 10);
    expect(mocks.listByTag).toHaveBeenCalledWith("writing", 1, 20);
  });

  it("uses only the dedicated sitemap repository query while retaining full article details", async () => {
    expect(await getSitemapEntries()).toEqual([
      { slug: summary.slug, updated_at: summary.updated_at },
    ]);
    expect(mocks.listSitemap).toHaveBeenCalledOnce();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.listByTag).not.toHaveBeenCalled();
    expect(await getPostBySlug(summary.slug)).toEqual(detail);
    expect(mocks.getBySlug).toHaveBeenCalledWith(summary.slug);
  });

  it("does not open a database for sitemap generation before installation", async () => {
    mocks.installed.mockReturnValue(null);
    expect(await getSitemapEntries()).toEqual([]);
    expect(mocks.listSitemap).not.toHaveBeenCalled();
  });
});
