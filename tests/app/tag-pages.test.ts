import { beforeEach, describe, expect, it, vi } from "vitest";
import TagPage from "@/app/(public)/tags/[slug]/page";
import PaginatedTagPage, {
  generateMetadata,
} from "@/app/(public)/tags/[slug]/page/[pageNumber]/page";
import { GET as getTagFeed } from "@/app/(public)/tags/[slug]/rss.xml/route";

const mocks = vi.hoisted(() => ({
  tag: vi.fn(),
  posts: vi.fn(),
  recent: vi.fn(),
}));
vi.mock("@/lib/queries", () => ({
  getTagBySlug: mocks.tag,
  getPostsByTag: mocks.posts,
  getRecentPostsByTag: mocks.recent,
  getAllTags: vi.fn(),
  getSiteSettings: vi.fn().mockResolvedValue(null),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
}));

beforeEach(() => {
  mocks.tag.mockResolvedValue({ id: "t", name: "Writing", slug: "writing" });
  mocks.posts.mockResolvedValue({
    items: [],
    total: 205,
    page: 21,
    pageSize: 10,
    totalPages: 21,
  });
  mocks.recent.mockResolvedValue([]);
});

describe("public tag pagination routes", () => {
  it("uses the real count and first page on the main tag page", async () => {
    const result = await TagPage({
      params: Promise.resolve({ slug: "writing" }),
    });
    expect(mocks.posts).toHaveBeenCalledWith("writing", 1, 10);
    expect(result.props.result.total).toBe(205);
  });

  it("serves articles after 200 and preserves next/previous metadata", async () => {
    const params = Promise.resolve({ slug: "writing", pageNumber: "21" });
    const result = await PaginatedTagPage({ params });
    expect(result.props.result.total).toBe(205);
    expect(mocks.posts).toHaveBeenCalledWith("writing", 21, 10);
    expect(await generateMetadata({ params })).toMatchObject({
      alternates: { canonical: "/tags/writing/page/21" },
      pagination: { previous: "/tags/writing/page/20", next: null },
    });
  });

  it.each(["0", "-1", "invalid", "9007199254740992", "22"])(
    "rejects invalid or out-of-range page %s",
    async (pageNumber) => {
      await expect(
        PaginatedTagPage({
          params: Promise.resolve({ slug: "writing", pageNumber }),
        }),
      ).rejects.toThrow("NOT_FOUND");
    },
  );

  it("redirects page one to the canonical tag URL", async () => {
    await expect(
      PaginatedTagPage({
        params: Promise.resolve({ slug: "writing", pageNumber: "1" }),
      }),
    ).rejects.toThrow("REDIRECT:/tags/writing");
  });

  it("uses the separate recent-post query for the RSS feed", async () => {
    const response = await getTagFeed(
      new Request("https://blog.example/tags/writing/rss.xml"),
      { params: Promise.resolve({ slug: "writing" }) },
    );
    expect(response.status).toBe(200);
    expect(mocks.recent).toHaveBeenCalledWith("writing");
    expect(mocks.posts).not.toHaveBeenCalled();
  });
});
