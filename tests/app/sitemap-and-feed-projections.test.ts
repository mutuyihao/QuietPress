import { beforeEach, describe, expect, it, vi } from "vitest";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { GET as getFeed } from "@/app/rss.xml/route";
import { GET as getTagFeed } from "@/app/(public)/tags/[slug]/rss.xml/route";
import type { PostSummary, SitemapEntry } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  sitemap: vi.fn(),
  posts: vi.fn(),
  recent: vi.fn(),
}));
vi.mock("@/lib/install/config", () => ({ getInstallationConfig: () => ({}) }));
vi.mock("@/lib/queries", () => ({
  getSitemapEntries: mocks.sitemap,
  getPublishedPosts: mocks.posts,
  getRecentPostsByTag: mocks.recent,
  getSiteSettings: async () => ({
    base_url: "https://blog.example",
    site_name: "QuietPress",
    site_description: "Site description",
  }),
  getAllTags: async () => [
    {
      id: "tag",
      name: "Writing & notes",
      slug: "writing",
      created_at: "2026-12-01T00:00:00Z",
    },
  ],
  getTagBySlug: async () => ({
    id: "tag",
    name: "Writing & notes",
    slug: "writing",
    created_at: "2026-12-01T00:00:00Z",
  }),
}));

const summary: PostSummary = {
  id: "post",
  title: "A & B",
  slug: "a-b",
  excerpt: "An excerpt & a note",
  status: "published",
  reading_time_minutes: 2,
  views_count: 1,
  published_at: "2026-12-01T00:00:00Z",
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-12-05T00:00:00Z",
  tags: [{ id: "tag", name: "Writing & notes", slug: "writing" }],
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.posts.mockResolvedValue({
    items: [summary],
    total: 1,
    page: 1,
    pageSize: 100,
    totalPages: 1,
  });
  mocks.recent.mockResolvedValue([summary]);
});

describe("sitemap and RSS projections", () => {
  it("includes all dedicated sitemap entries beyond one thousand without loading article summaries or bodies", async () => {
    const entries: SitemapEntry[] = Array.from(
      { length: 1005 },
      (_, index) => ({
        slug: `article-${index + 1}`,
        updated_at: "2026-12-05T00:00:00Z",
      }),
    );
    mocks.sitemap.mockResolvedValue(entries);
    const result = await sitemap();
    expect((await robots()).sitemap).toBe("https://blog.example/sitemap.xml");
    expect(
      result.filter((entry) => entry.url.includes("/posts/")),
    ).toHaveLength(1005);
    expect(result).toContainEqual({
      url: "https://blog.example/posts/article-1005",
      lastModified: new Date("2026-12-05T00:00:00Z"),
      changeFrequency: "weekly",
      priority: 0.9,
    });
    expect(mocks.sitemap).toHaveBeenCalledOnce();
    expect(mocks.posts).not.toHaveBeenCalled();
    expect(mocks.recent).not.toHaveBeenCalled();
  });

  it("keeps root and tag feeds as escaped excerpt feeds with summary-only input", async () => {
    const root = await getFeed(
      new Request("https://blog.example/rss.xml"),
      undefined,
    );
    const tag = await getTagFeed(
      new Request("https://blog.example/tags/writing/rss.xml"),
      { params: Promise.resolve({ slug: "writing" }) },
    );
    for (const response of [root, tag]) {
      expect(response.status).toBe(200);
      const xml = await response.text();
      expect(xml).toContain("<title>A &amp; B</title>");
      expect(xml).toContain(
        "<description>An excerpt &amp; a note</description>",
      );
      expect(xml).toContain("<category>Writing &amp; notes</category>");
      expect(xml).toContain("<link>https://blog.example/posts/a-b</link>");
      expect(xml).toContain("<pubDate>Tue, 01 Dec 2026 00:00:00 GMT</pubDate>");
    }
    expect(mocks.posts).toHaveBeenCalledWith(1, 100);
    expect(mocks.recent).toHaveBeenCalledWith("writing");
  });
});
