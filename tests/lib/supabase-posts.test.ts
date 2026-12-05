import { describe, expect, it, vi } from "vitest";
import { SupabasePostRepository } from "@/lib/db/supabase/posts";

function createSearchAdminSupabaseMock() {
  let capturedOr = "";

  const query = {
    data: [],
    error: null,
    select() {
      return this;
    },
    order() {
      return this;
    },
    limit() {
      return this;
    },
    eq() {
      return this;
    },
    or(value: string) {
      capturedOr = value;
      return this;
    },
  };

  return {
    supabase: {
      from() {
        return query;
      },
    },
    getCapturedOr() {
      return capturedOr;
    },
  };
}

describe("SupabasePostRepository.searchAdmin", () => {
  it("keeps comma punctuation inside PostgREST or filter values", async () => {
    const { supabase, getCapturedOr } = createSearchAdminSupabaseMock();
    const repository = new SupabasePostRepository(supabase as never);

    await repository.searchAdmin("hello, world (v2)");

    expect(getCapturedOr()).toBe(
      [
        'title.ilike."%hello, world (v2)%"',
        'slug.ilike."%hello, world (v2)%"',
        'excerpt.ilike."%hello, world (v2)%"',
        'content_markdown.ilike."%hello, world (v2)%"',
      ].join(","),
    );
  });

  it("escapes ilike wildcards while preserving punctuation", async () => {
    const { supabase, getCapturedOr } = createSearchAdminSupabaseMock();
    const repository = new SupabasePostRepository(supabase as never);

    await repository.searchAdmin("100%_done, ok");

    expect(getCapturedOr()).toContain('title.ilike."%100\\\\%\\\\_done, ok%"');
  });
});

function createGetBySlugSupabaseMock(matchSlug: string) {
  const capturedSlugValues: string[] = [];
  const post = {
    id: "post-id",
    title: "Title",
    slug: matchSlug,
    excerpt: null,
    content_markdown: "",
    cover_image_url: null,
    status: "published",
    seo_title: null,
    seo_description: null,
    canonical_url: null,
    noindex: false,
    reading_time_minutes: 1,
    views_count: 0,
    published_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    post_tags: [],
  };

  const query = {
    select() {
      return this;
    },
    eq() {
      return this;
    },
    in(column: string, values: string[]) {
      if (column === "slug") capturedSlugValues.push(...values);
      return this;
    },
    lte() {
      return this;
    },
    then(resolve: (value: unknown) => unknown) {
      return Promise.resolve({
        data: capturedSlugValues.includes(matchSlug) ? [post] : [],
        error: null,
      }).then(resolve);
    },
  };

  return {
    supabase: {
      from() {
        return query;
      },
    },
    getCapturedSlugValues() {
      return capturedSlugValues;
    },
  };
}

function createRedirectSupabaseMock() {
  const post = {
    id: "post-id",
    title: "New title",
    slug: "new-title",
    excerpt: null,
    content_markdown: "",
    cover_image_url: null,
    status: "published",
    seo_title: null,
    seo_description: null,
    canonical_url: null,
    noindex: false,
    reading_time_minutes: 1,
    views_count: 0,
    published_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    post_tags: [],
  };

  function createQuery(table: string) {
    const filters = new Map<string, string[]>();

    return {
      select() {
        return this;
      },
      eq() {
        return this;
      },
      in(column: string, values: string[]) {
        filters.set(column, values);
        return this;
      },
      lte() {
        return this;
      },
      then(resolve: (value: unknown) => unknown) {
        if (table === "post_slug_redirects") {
          return Promise.resolve({
            data: filters.get("slug")?.includes("old-title")
              ? [{ post_id: "post-id", slug: "old-title" }]
              : [],
            error: null,
          }).then(resolve);
        }

        if (table === "posts" && filters.get("id")?.includes("post-id")) {
          return Promise.resolve({ data: [post], error: null }).then(resolve);
        }

        return Promise.resolve({ data: [], error: null }).then(resolve);
      },
    };
  }

  return {
    supabase: {
      from(table: string) {
        return createQuery(table);
      },
    },
  };
}

describe("SupabasePostRepository.getBySlug", () => {
  it("batches comma-containing slug variants as literal filter values", async () => {
    const slug = "hello\uFF0Cworld";
    const { supabase, getCapturedSlugValues } =
      createGetBySlugSupabaseMock(slug);
    const repository = new SupabasePostRepository(supabase as never);

    const post = await repository.getBySlug("hello%EF%BC%8Cworld");

    expect(post?.slug).toBe(slug);
    expect(getCapturedSlugValues()).toEqual(
      expect.arrayContaining(["hello%EF%BC%8Cworld", slug]),
    );
  });

  it("resolves old slugs through the slug redirect table", async () => {
    const { supabase } = createRedirectSupabaseMock();
    const repository = new SupabasePostRepository(supabase as never);

    const post = await repository.getBySlug("old-title");

    expect(post?.slug).toBe("new-title");
  });
});

describe("manual post publication", () => {
  it("sends editor changes and bulk publishing through the same atomic update", async () => {
    const requestId = "11111111-1111-4111-8111-111111111111";
    const expectedVersion = "22222222-2222-4222-8222-222222222222";
    const rpc = vi.fn().mockResolvedValue({
      error: null,
      data: {
        ok: true,
        postId: "archive",
        slug: "revised",
        contentVersion: "33333333-3333-4333-8333-333333333333",
        replayed: false,
      },
    });
    const repository = new SupabasePostRepository({ rpc } as never);

    await repository.saveEdit(
      "archive",
      {
        status: "published",
        title: "Revised",
        coverImageUrl: null,
      },
      "owner",
      ["tag"],
      { requestId, expectedVersion },
    );
    await repository.updateStatus(["archive", "draft"], "published");

    expect(rpc.mock.calls).toEqual([
      [
        "quietpress_save_post_v2",
        {
          post_id: "archive",
          is_new: false,
          editor_id: "owner",
          tag_ids: ["tag"],
          request_id: requestId,
          expected_version: expectedVersion,
          request_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
          post_fields: {
            title: "Revised",
            cover_image_url: null,
            status: "published",
          },
        },
      ],
      [
        "quietpress_update_post_status_rows",
        {
          post_ids: ["archive", "draft"],
          next_status: "published",
          post_fields: {},
        },
      ],
    ]);
  });
});
