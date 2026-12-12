import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PostWithTags } from "@/lib/types";
import { createRepositories } from "@/lib/db";
import { revalidatePostVisibility } from "@/lib/blog/revalidation";
import {
  runConfirmedMutation,
  getBlogAnalyticsSummary,
  updateBlogPost,
} from "@/lib/blog-service";

vi.mock("@/lib/db", () => ({
  createRepositories: vi.fn(),
}));

vi.mock("@/lib/blog/revalidation", () => ({
  revalidateAllContent: vi.fn(),
  revalidateCommentContent: vi.fn(),
  revalidatePostContent: vi.fn(),
  revalidatePostVisibility: vi.fn(),
  revalidateSettingsContent: vi.fn(),
  revalidateTagContent: vi.fn(),
}));

function createExistingPost(): PostWithTags {
  return {
    id: "post-id",
    title: "Original title",
    slug: "stable-slug",
    excerpt: null,
    content_markdown: "Original content",
    cover_image_url: null,
    status: "draft",
    seo_title: null,
    seo_description: null,
    canonical_url: null,
    noindex: false,
    reading_time_minutes: 1,
    views_count: 0,
    published_at: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    author_id: "user-id",
    tags: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("updateBlogPost", () => {
  it("updates slug on title change and stores the old slug as a redirect", async () => {
    const existingPost = createExistingPost();
    const posts = {
      readWriteReceipt: vi.fn().mockResolvedValue(null),
      getById: vi.fn().mockResolvedValue(existingPost),
      findSlugsByPrefix: vi.fn().mockResolvedValue([]),
      saveEdit: vi.fn().mockResolvedValue({
        id: "post-id",
        slug: "new-title",
        contentVersion: "33333333-3333-4333-8333-333333333333",
        replayed: false,
      }),
    };

    vi.mocked(createRepositories).mockReturnValue({
      posts,
      tags: { list: vi.fn().mockResolvedValue([]) },
      settings: {},
    } as never);

    await updateBlogPost(
      { supabase: {} as never, userId: "user-id" },
      {
        id: "post-id",
        title: "New Title",
        request_id: "11111111-1111-4111-8111-111111111111",
        expected_version: "22222222-2222-4222-8222-222222222222",
      },
    );

    expect(posts.saveEdit).toHaveBeenCalledWith(
      "post-id",
      { title: "New Title", slug: "new-title" },
      "user-id",
      null,
      {
        requestId: "11111111-1111-4111-8111-111111111111",
        expectedVersion: "22222222-2222-4222-8222-222222222222",
        requestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    );
    expect(revalidatePostVisibility).toHaveBeenCalledWith([
      "new-title",
      "stable-slug",
    ]);
  });
});

describe("confirmed MCP writes", () => {
  it("invalidates the original slug even after losing a publication response", async () => {
    const post = "11111111-1111-4111-8111-111111111111";
    const version = "22222222-2222-4222-8222-222222222222";
    const rpc = vi.fn().mockResolvedValue({
      data: { slug: "stable-slug", content_version: version, replayed: true },
      error: null,
    });
    const command = { action: "publish_post", id: post } as const;
    await expect(
      runConfirmedMutation(
        { supabase: { rpc } as never, userId: "user-id" },
        "client",
        "publish-once",
        command,
      ),
    ).resolves.toEqual({
      id: post,
      status: "published",
      replayed: true,
      slug: "stable-slug",
      content_version: version,
    });
    expect(rpc).toHaveBeenCalledWith("quietpress_mcp_mutation", {
      editor_id: "user-id",
      operation_id: expect.stringMatching(/^[0-9a-f]{64}$/),
      request_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      command,
    });
    expect(revalidatePostVisibility).toHaveBeenCalledWith(["stable-slug"]);
  });

  it("never reports a database failure as zero articles or comments", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValue({ data: null, error: { message: "read failed" } });
    vi.mocked(createRepositories).mockReturnValue({
      settings: { get: async () => ({ site_name: "Test" }) },
    } as never);
    await expect(
      getBlogAnalyticsSummary({
        supabase: { rpc } as never,
        userId: "user-id",
      }),
    ).rejects.toThrow("Analytics unavailable");
  });
});
