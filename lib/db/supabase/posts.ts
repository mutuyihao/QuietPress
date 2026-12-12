import {
  postMutationSchema,
  type SelectedPost,
  type PostOperation,
} from "../selected-posts";
import type { DataClient } from "@/lib/db/data-client";
import type {
  ArchivePost,
  PostStatus,
  PostWithTags,
  PostSummary,
  PostSummaryTag,
  SearchPostResult,
  SitemapEntry,
  Tag,
} from "@/lib/types";
import { POST_SUMMARY_SELECT } from "@/lib/db/post-projections";
export { POST_SUMMARY_SELECT } from "@/lib/db/post-projections";
import type {
  ChangedPost,
  PostRepository,
  CreatePostInput,
  UpdatePostInput,
  PaginatedResult,
  AdminPostFilters,
  AdminPostPage,
} from "../types";
import { getRouteSegmentVariants } from "@/lib/route-segments";
import { slugify } from "@/lib/blog-utils";
import { normalizePostSlugBase } from "@/lib/post-slugs";
import { logger } from "@/lib/logger";
import { createHash, randomUUID } from "node:crypto";
import {
  PostWriteError,
  normalizePostWriteUuid,
  type PostWriteErrorCode,
  type CreatePostWriteOptions,
  type PostWriteResult,
  type UpdatePostWriteOptions,
} from "@/lib/post-write";

export const POST_WITH_TAGS_SELECT = "*, post_tags(tags(*))";
const PUBLIC_ARCHIVE_PAGE_SIZE = 1000;

type PostRow = Omit<PostWithTags, "tags">;

function parsePostWriteResult(
  data: unknown,
  expectedPostId?: string,
): PostWriteResult {
  const result =
    data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  if (
    result?.ok === false &&
    typeof result.code === "string" &&
    ["POST_CONFLICT", "POST_NOT_FOUND", "REQUEST_ID_REUSED"].includes(
      result.code,
    )
  )
    throw new PostWriteError(result.code as PostWriteErrorCode);
  if (
    result?.ok !== true ||
    typeof result.postId !== "string" ||
    (expectedPostId !== undefined &&
      normalizePostWriteUuid(result.postId) !== expectedPostId) ||
    typeof result.slug !== "string" ||
    typeof result.contentVersion !== "string" ||
    !result.contentVersion ||
    typeof result.replayed !== "boolean"
  )
    throw new Error("Invalid post save response");
  return {
    id: normalizePostWriteUuid(result.postId),
    slug: result.slug,
    contentVersion: normalizePostWriteUuid(result.contentVersion),
    replayed: result.replayed,
  };
}

function validateRequestHash(value: string): string {
  if (!/^[a-f0-9]{64}$/.test(value))
    throw new Error("Invalid post request hash");
  return value;
}

interface PostTagRow {
  post_id: string;
  tags?: Tag | Tag[] | null;
}

export interface NestedPostRow extends PostRow {
  post_tags?: PostTagRow[] | null;
}

export interface NestedPostSummaryRow extends Omit<PostSummary, "tags"> {
  post_tags?: { tags?: PostSummaryTag | PostSummaryTag[] | null }[] | null;
}

interface SlugRedirectRow {
  post_id: string;
  slug: string;
}

type PostUpdatePayload = Partial<{
  title: string;
  slug: string;
  excerpt: string | null;
  content_markdown: string;
  cover_image_url: string | null;
  seo_title: string | null;
  seo_description: string | null;
  canonical_url: string | null;
  noindex: boolean;
  reading_time_minutes: number;
}>;

function getPostSlugVariants(slug: string): string[] {
  const routeVariants = getRouteSegmentVariants(slug);
  const legacySlugVariants = routeVariants.map((variant) => slugify(variant));
  return Array.from(new Set([...routeVariants, ...legacySlugVariants]));
}

function isArchivePost(value: unknown): value is ArchivePost {
  if (!value || typeof value !== "object") return false;

  const row = value as Partial<ArchivePost>;
  return (
    typeof row.id === "string" &&
    typeof row.title === "string" &&
    typeof row.slug === "string" &&
    (typeof row.published_at === "string" || row.published_at === null) &&
    typeof row.created_at === "string"
  );
}

function escapeIlikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function quotePostgrestFilterValue(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function getNestedTags<T extends PostSummaryTag>(
  value: { tags?: T | T[] | null }[] | null | undefined,
): T[] {
  if (!Array.isArray(value)) return [];

  const tags: T[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;

    const nested = item.tags;
    if (Array.isArray(nested)) {
      for (const tag of nested) {
        if (tag) tags.push(tag);
      }
    } else if (nested) {
      tags.push(nested);
    }
  }

  return tags;
}

export function mapNestedPost(post: NestedPostRow): PostWithTags {
  const { post_tags: postTags, ...postData } = post;
  return {
    ...postData,
    tags: getNestedTags(postTags),
  } as PostWithTags;
}

export function mapNestedPostSummary(post: NestedPostSummaryRow): PostSummary {
  return {
    id: post.id,
    title: post.title,
    slug: post.slug,
    excerpt: post.excerpt,
    status: post.status,
    reading_time_minutes: post.reading_time_minutes,
    views_count: post.views_count,
    published_at: post.published_at,
    created_at: post.created_at,
    updated_at: post.updated_at,
    ...(post.content_version === undefined
      ? {}
      : { content_version: post.content_version }),
    tags: getNestedTags(post.post_tags).map(({ id, name, slug }) => ({
      id,
      name,
      slug,
    })),
  };
}

async function attachTags(
  supabase: DataClient,
  posts: Omit<SearchPostResult, "tags">[],
): Promise<SearchPostResult[]> {
  if (posts.length === 0) return [];

  const postIds = posts.map((p) => p.id as string);

  const { data: allPostTags, error } = await supabase
    .from("post_tags")
    .select("post_id, tags(id,name,slug)")
    .in("post_id", postIds);

  if (error) throw new Error(error.message);
  const postTagsMap = new Map<string, PostSummaryTag[]>();
  if (allPostTags) {
    allPostTags.forEach((pt) => {
      const tag = Array.isArray(pt.tags) ? pt.tags[0] : pt.tags;
      if (tag) {
        const arr = postTagsMap.get(pt.post_id) || [];
        arr.push({ id: tag.id, name: tag.name, slug: tag.slug });
        postTagsMap.set(pt.post_id, arr);
      }
    });
  }

  return posts.map((post) => ({
    id: post.id,
    title: post.title,
    slug: post.slug,
    excerpt: post.excerpt,
    published_at: post.published_at,
    created_at: post.created_at,
    tags: postTagsMap.get(post.id) || [],
  }));
}

export class SupabasePostRepository implements PostRepository {
  constructor(private supabase: DataClient) {}

  private async getPostBySlugVariants(
    slugVariants: string[],
    publishedOnly: boolean,
  ): Promise<PostWithTags | null> {
    let request = this.supabase
      .from("posts")
      .select(POST_WITH_TAGS_SELECT)
      .in("slug", slugVariants);
    if (publishedOnly)
      request = request
        .eq("status", "published")
        .lte("published_at", new Date().toISOString());
    const { data, error } = await request;
    if (error) throw new Error(error.message);
    const postsBySlug = new Map((data ?? []).map((post) => [post.slug, post]));
    for (const variant of slugVariants) {
      const post = postsBySlug.get(variant);
      if (post) return mapNestedPost(post);
    }
    return null;
  }

  private async getPostByRedirectSlugVariants(
    slugVariants: string[],
    publishedOnly: boolean,
  ): Promise<PostWithTags | null> {
    const { data: redirects, error } = await this.supabase
      .from("post_slug_redirects")
      .select("post_id,slug")
      .in("slug", slugVariants);
    if (error) throw new Error(error.message);
    if (!redirects?.length) return null;
    const redirectsBySlug = new Map(
      redirects.map((row: SlugRedirectRow) => [row.slug, row.post_id]),
    );
    let request = this.supabase
      .from("posts")
      .select(POST_WITH_TAGS_SELECT)
      .in("id", [
        ...new Set(redirects.map((row: SlugRedirectRow) => row.post_id)),
      ]);
    if (publishedOnly)
      request = request
        .eq("status", "published")
        .lte("published_at", new Date().toISOString());
    const { data: posts, error: postError } = await request;
    if (postError) throw new Error(postError.message);
    const postsById = new Map((posts ?? []).map((post) => [post.id, post]));
    for (const variant of slugVariants) {
      const id = redirectsBySlug.get(variant);
      const post = id && postsById.get(id);
      if (post) return mapNestedPost(post);
    }
    return null;
  }

  async list(page = 1, pageSize = 10): Promise<PaginatedResult<PostSummary>> {
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;
    const now = new Date().toISOString();

    const {
      data: posts,
      count,
      error,
    } = await this.supabase
      .from("posts")
      .select(POST_SUMMARY_SELECT, { count: "exact" })
      .eq("status", "published")
      .lte("published_at", now)
      .order("published_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to);

    if (error) throw new Error(error.message);
    if (!posts) {
      return { items: [], total: 0, page, pageSize, totalPages: 0 };
    }

    const total = count ?? posts.length;
    return {
      items: posts.map((post) => mapNestedPostSummary(post)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async listAll(): Promise<PostWithTags[]> {
    const { data: posts, error } = await this.supabase
      .from("posts")
      .select(POST_WITH_TAGS_SELECT)
      .order("updated_at", { ascending: false });

    if (error) throw new Error(error.message);
    if (!posts) return [];
    return posts.map((post) => mapNestedPost(post));
  }

  async listArchive(): Promise<ArchivePost[]> {
    const now = new Date().toISOString();
    const archivePosts: ArchivePost[] = [];

    for (let from = 0; ; from += PUBLIC_ARCHIVE_PAGE_SIZE) {
      const to = from + PUBLIC_ARCHIVE_PAGE_SIZE - 1;
      const { data: posts, error } = await this.supabase
        .from("posts")
        .select("id, title, slug, published_at, created_at")
        .eq("status", "published")
        .lte("published_at", now)
        .order("published_at", { ascending: false })
        .range(from, to);

      if (error) throw new Error(error.message);
      if (!posts) return [];

      archivePosts.push(...posts.filter(isArchivePost));
      if (posts.length < PUBLIC_ARCHIVE_PAGE_SIZE) break;
    }

    return archivePosts;
  }

  async listSitemap(): Promise<SitemapEntry[]> {
    const now = new Date().toISOString();
    const entries: SitemapEntry[] = [];
    let afterId: string | undefined;
    for (;;) {
      let request = this.supabase
        .from("posts")
        .select("id,slug,updated_at")
        .eq("status", "published")
        .eq("noindex", false)
        .lte("published_at", now)
        .order("id", { ascending: true })
        .limit(PUBLIC_ARCHIVE_PAGE_SIZE);
      if (afterId !== undefined) request = request.gt("id", afterId);
      const { data, error } = await request;
      if (error) throw new Error(error.message);
      if (!data?.length) break;
      for (const row of data) {
        if (
          typeof row.id !== "string" ||
          typeof row.slug !== "string" ||
          typeof row.updated_at !== "string"
        )
          throw new Error("Invalid sitemap entry");
        entries.push({ slug: row.slug, updated_at: row.updated_at });
      }
      const nextId = data.at(-1)!.id as string;
      if (nextId === afterId) throw new Error("Invalid sitemap cursor");
      afterId = nextId;
      if (data.length < PUBLIC_ARCHIVE_PAGE_SIZE) break;
    }
    return entries;
  }

  async listPublishedSlugs(): Promise<string[]> {
    const { data, error } = await this.supabase
      .from("posts")
      .select("slug")
      .eq("status", "published")
      .lte("published_at", new Date().toISOString())
      .order("published_at", { ascending: false })
      .limit(1000);

    if (error) throw new Error(error.message);
    if (!data) return [];
    return data
      .map((row) => row.slug)
      .filter((slug): slug is string => typeof slug === "string");
  }

  async listAdmin(
    page = 1,
    pageSize = 50,
    filters: AdminPostFilters = {},
  ): Promise<AdminPostPage> {
    const safePage = Number.isFinite(page)
      ? Math.min(Math.max(1, Math.trunc(page)), 2_147_483_647)
      : 1;
    const safePageSize = Number.isFinite(pageSize)
      ? Math.min(Math.max(Math.trunc(pageSize), 1), 100)
      : 50;
    const query = (filters.query ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200);
    const { data, error } = await this.supabase.rpc("quietpress_admin_posts", {
      search_query: query,
      filter_status: filters.status ?? "all",
      page_number: safePage,
      page_size: safePageSize,
    });
    if (error) throw new Error(error.message);
    if (
      !data ||
      !Array.isArray(data.items) ||
      !data.statusCounts ||
      !Number.isSafeInteger(data.total) ||
      data.total < 0 ||
      !["all", "draft", "scheduled", "published", "archived"].every(
        (status) =>
          Number.isSafeInteger(data.statusCounts[status]) &&
          data.statusCounts[status] >= 0,
      )
    )
      throw new Error("Invalid admin post query response");
    const total = data.total as number;
    return {
      items: (data.items as NestedPostSummaryRow[]).map(mapNestedPostSummary),
      total,
      page: safePage,
      pageSize: safePageSize,
      totalPages: Math.ceil(total / safePageSize),
      statusCounts: data.statusCounts as AdminPostPage["statusCounts"],
    };
  }

  async findSlugsByPrefix(
    prefix: string,
    excludingId?: string,
  ): Promise<string[]> {
    const safePrefix = normalizePostSlugBase(prefix);
    let query = this.supabase
      .from("posts")
      .select("slug")
      .or(`slug.eq.${safePrefix},slug.like.${safePrefix}-%`)
      .limit(1000);

    if (excludingId) {
      query = query.neq("id", excludingId);
    }

    const { data, error } = await query;
    if (error) throw new Error(error.message);
    const postSlugs = !data
      ? []
      : data
          .map((row) => row.slug)
          .filter((slug): slug is string => typeof slug === "string");

    let redirectQuery = this.supabase
      .from("post_slug_redirects")
      .select("slug, post_id")
      .or(`slug.eq.${safePrefix},slug.like.${safePrefix}-%`)
      .limit(1000);

    if (excludingId) {
      redirectQuery = redirectQuery.neq("post_id", excludingId);
    }

    const { data: redirects, error: redirectError } = await redirectQuery;
    if (redirectError) throw new Error(redirectError.message);
    const redirectSlugs = (redirects || [])
      .map((row) => row.slug)
      .filter((slug): slug is string => typeof slug === "string");

    return Array.from(new Set([...postSlugs, ...redirectSlugs]));
  }

  async getBySlug(slug: string): Promise<PostWithTags | null> {
    const slugVariants = getPostSlugVariants(slug);

    return (
      (await this.getPostBySlugVariants(slugVariants, true)) ||
      (await this.getPostByRedirectSlugVariants(slugVariants, true))
    );
  }

  async getBySlugAny(slug: string): Promise<PostWithTags | null> {
    const slugVariants = getPostSlugVariants(slug);

    return (
      (await this.getPostBySlugVariants(slugVariants, false)) ||
      (await this.getPostByRedirectSlugVariants(slugVariants, false))
    );
  }

  async getById(id: string): Promise<PostWithTags | null> {
    const { data: post, error } = await this.supabase
      .from("posts")
      .select(POST_WITH_TAGS_SELECT)
      .eq("id", id)
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!post) return null;

    return mapNestedPost(post);
  }

  async listByTag(
    tagSlug: string,
    page = 1,
    pageSize = 10,
  ): Promise<PaginatedResult<PostSummary>> {
    const safePageSize = Number.isSafeInteger(pageSize)
      ? Math.min(Math.max(pageSize, 1), 100)
      : 10;
    const safePage = Number.isSafeInteger(page)
      ? Math.min(Math.max(page, 1), 2_147_483_647)
      : 1;
    const tagSlugVariants = getRouteSegmentVariants(tagSlug);
    const { data, error } = await this.supabase.rpc("quietpress_posts_by_tag", {
      tag_slugs: tagSlugVariants,
      page_number: safePage,
      page_size: safePageSize,
    });
    if (error) throw new Error(error.message);
    if (
      !data ||
      !Array.isArray(data.items) ||
      !Number.isSafeInteger(data.total) ||
      data.total < 0
    )
      throw new Error("Invalid tag post query response");
    const items = (data.items as NestedPostSummaryRow[]).map(
      mapNestedPostSummary,
    );
    const total = data.total as number;
    return {
      items,
      total,
      page: safePage,
      pageSize: safePageSize,
      totalPages: Math.ceil(total / safePageSize),
    };
  }

  async search(query: string): Promise<SearchPostResult[]> {
    const normalized = query.replace(/\s+/g, " ").trim().slice(0, 200);
    const { data: posts, error } = await this.supabase.rpc("search_posts", {
      search_query: normalized,
      limit_count: 20,
    });

    if (error) throw new Error(error.message);
    if (!posts) return [];
    return attachTags(this.supabase, posts);
  }

  async searchAdmin(
    query: string,
    status: PostStatus | "all" = "all",
    limit = 20,
  ): Promise<PostSummary[]> {
    const normalized = query.replace(/\s+/g, " ").trim().slice(0, 200);
    const safeLimit = Math.min(Math.max(limit, 1), 100);

    let request = this.supabase
      .from("posts")
      .select(POST_SUMMARY_SELECT)
      .order("updated_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(safeLimit);

    if (status && status !== "all") {
      request = request.eq("status", status);
    }

    if (normalized) {
      const pattern = quotePostgrestFilterValue(
        `%${escapeIlikePattern(normalized)}%`,
      );
      request = request.or(
        [
          `title.ilike.${pattern}`,
          `slug.ilike.${pattern}`,
          `excerpt.ilike.${pattern}`,
          `content_markdown.ilike.${pattern}`,
        ].join(","),
      );
    }

    const { data: posts, error } = await request;
    if (error) throw new Error(error.message);
    if (!posts) return [];
    return posts.map(mapNestedPostSummary);
  }

  async create(
    input: CreatePostInput,
    options?: CreatePostWriteOptions,
  ): Promise<PostWriteResult> {
    const requestId = normalizePostWriteUuid(
      options?.requestId ?? randomUUID(),
    );
    return this.persistEdit(
      requestId,
      input,
      input.authorId,
      input.tagIds,
      true,
      requestId,
      null,
      options?.requestHash,
    );
  }

  async readWriteReceipt(
    editorId: string,
    requestId: string,
    requestHash: string,
  ): Promise<PostWriteResult | null> {
    const { data, error } = await this.supabase.rpc(
      "quietpress_post_write_receipt",
      {
        editor_id: normalizePostWriteUuid(editorId),
        request_id: normalizePostWriteUuid(requestId),
        request_hash: validateRequestHash(requestHash),
      },
    );
    if (error) throw new Error(error.message);
    return data === null ? null : parsePostWriteResult(data);
  }

  async saveEdit(
    id: string,
    input: UpdatePostInput,
    editorId: string,
    tagIds: string[] | null,
    options: UpdatePostWriteOptions,
  ): Promise<PostWriteResult> {
    if (!options?.expectedVersion || !options.requestId)
      throw new Error(
        "An explicit requestId and expectedVersion from the loaded post are required",
      );
    return this.persistEdit(
      normalizePostWriteUuid(id),
      input,
      editorId,
      tagIds,
      false,
      normalizePostWriteUuid(options.requestId),
      normalizePostWriteUuid(options.expectedVersion),
      options.requestHash,
    );
  }

  private async persistEdit(
    id: string,
    input: UpdatePostInput,
    editorId: string,
    tagIds: string[] | null,
    isNew: boolean,
    requestId: string,
    expectedVersion: string | null,
    originalRequestHash?: string,
  ): Promise<PostWriteResult> {
    editorId = normalizePostWriteUuid(editorId);
    const fields = Object.fromEntries(
      Object.entries({
        title: input.title,
        slug: input.slug,
        excerpt: input.excerpt,
        content_markdown: input.contentMarkdown,
        cover_image_url: input.coverImageUrl,
        status: input.status,
        seo_title: input.seoTitle,
        seo_description: input.seoDescription,
        canonical_url: input.canonicalUrl,
        noindex: input.noindex,
        reading_time_minutes: input.readingTimeMinutes,
        published_at: input.publishedAt,
      }).filter(([, value]) => value !== undefined),
    );
    const normalizedTags =
      tagIds === null
        ? null
        : [...new Set(tagIds.map(normalizePostWriteUuid))].sort();
    // Hash semantic editor input in a fixed order. Slugs are generated from the
    // title and can differ on retry; publishing "now" must not change the key.
    const requestHash =
      originalRequestHash !== undefined
        ? validateRequestHash(originalRequestHash)
        : createHash("sha256")
            .update(
              JSON.stringify({
                version: 1,
                postId: id,
                isNew,
                expectedVersion,
                editorId,
                fields: Object.fromEntries(
                  Object.entries(fields).filter(
                    ([key]) =>
                      (key !== "slug" || input.title === undefined) &&
                      !(key === "published_at" && input.status === "published"),
                  ),
                ),
                tagIds: normalizedTags,
              }),
            )
            .digest("hex");
    // A lost response can be retried after the deadline, even after cron ran.
    // Only a fresh schedule has to be in the future. Body-only edits omit status.
    if (
      input.status === "scheduled" &&
      !(Date.parse(input.publishedAt ?? "") > Date.now())
    ) {
      const previous = await this.readWriteReceipt(
        editorId,
        requestId,
        requestHash,
      );
      if (previous) return previous;
      throw new PostWriteError("INVALID_SCHEDULE");
    }
    const { data, error } = await this.supabase.rpc("quietpress_save_post_v2", {
      post_id: id,
      post_fields: fields,
      editor_id: editorId,
      tag_ids: normalizedTags,
      is_new: isNew,
      request_id: requestId,
      request_hash: requestHash,
      expected_version: expectedVersion,
    });
    if (error?.code === "23503" && normalizedTags?.length) {
      // This was a confirmed rollback. Looking up removed IDs is only for
      // presentation; a second read failure must not force the stale retry.
      let invalidTagIds: string[] = [];
      try {
        const tags = await this.supabase
          .from("tags")
          .select("id")
          .in("id", normalizedTags);
        if (!tags.error && tags.data) {
          const available = new Set(tags.data.map((tag) => tag.id));
          invalidTagIds = normalizedTags.filter((id) => !available.has(id));
        }
      } catch {
        // The author can still change the selection and submit a new request.
      }
      throw new PostWriteError("TAG_SELECTION_INVALID", invalidTagIds);
    }
    if (error) throw new Error(error.message);
    return parsePostWriteResult(data, id);
  }

  async mutateSelected(targets: SelectedPost[], operation: PostOperation) {
    if (!targets.length) return [];
    const { data, error } = await this.supabase.rpc(
      "quietpress_mutate_selected_posts",
      {
        targets: Object.fromEntries(
          targets.map(({ id, expectedVersion }) => [id, expectedVersion]),
        ),
        operation,
      },
    );
    if (error)
      throw new Error("无法操作文章，请检查站点是否已完成数据库升级。");
    const results = postMutationSchema.array().parse(data);
    const byId = new Map(results.map((row) => [row.id, row]));
    return targets.map(({ id }) => {
      const result = byId.get(id);
      if (!result) throw new Error("文章操作回执不完整，请刷新列表后核对。");
      return result;
    });
  }

  async delete(id: string): Promise<{ slug: string | null }> {
    const [post] = await this.deleteBatch([id]);
    return { slug: post?.slug ?? null };
  }

  async updateStatus(
    ids: string[],
    status: PostStatus,
    fields: PostUpdatePayload = {},
  ): Promise<ChangedPost[]> {
    if (ids.length === 0) return [];
    const { data, error } = await this.supabase.rpc(
      "quietpress_update_post_status_rows",
      {
        post_ids: ids,
        next_status: status,
        post_fields: fields,
      },
    );
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  async deleteBatch(ids: string[]): Promise<ChangedPost[]> {
    if (!ids.length) return [];
    const { data, error } = await this.supabase
      .from("posts")
      .delete()
      .in("id", ids)
      .select("id,slug");
    if (error) throw new Error(error.message);
    return data ?? [];
  }

  async incrementViews(id: string): Promise<void> {
    const { error } = await this.supabase.rpc("increment_post_views", {
      post_id: id,
    });
    if (error) {
      logger.warn("failed to increment post views", { err: error, postId: id });
    }
  }

  async getSlug(id: string): Promise<string | null> {
    const { data, error } = await this.supabase
      .from("posts")
      .select("slug")
      .eq("id", id)
      .maybeSingle();

    if (error) throw new Error(error.message);
    return data?.slug ?? null;
  }
}
