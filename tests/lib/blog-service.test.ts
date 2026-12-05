import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PostWithTags } from "@/lib/types";
import { createRepositories } from "@/lib/db";
import { revalidatePostVisibility } from "@/lib/blog/revalidation";
import { setBlogPostStatus, updateBlogPost } from "@/lib/blog-service";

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

describe("setBlogPostStatus", () => {
  it("uses the same manual publication operation for archived MCP posts", async () => {
    const existing = {
      ...createExistingPost(),
      status: "archived",
      published_at: "2020-01-01T00:00:00Z",
    };
    const posts = {
      getById: vi.fn().mockResolvedValue(existing),
      updateStatus: vi.fn().mockResolvedValue(undefined),
    };
    vi.mocked(createRepositories).mockReturnValue({ posts } as never);

    await setBlogPostStatus(
      { supabase: {} as never, userId: "user-id" },
      existing.id,
      "published",
    );

    expect(posts.updateStatus).toHaveBeenCalledWith([existing.id], "published");
    expect(revalidatePostVisibility).toHaveBeenCalledWith([existing.slug]);
  });
});
