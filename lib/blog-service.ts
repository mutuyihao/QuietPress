import type { ResolveStorageProvider } from "@/lib/storage/types";
import type { DataClient } from "@/lib/db/data-client";
import { calculateReadingTime, slugify } from "@/lib/blog-utils";
import { createRepositories } from "@/lib/db";
import { getUniquePostSlug } from "@/lib/post-slugs";
import { importQuietPressPackage } from "@/lib/migration/import";
import { createMigrationPreview } from "@/lib/migration/preview";
import { createQuietPressExport } from "@/lib/migration/export";
import type {
  MigrationImportOptions,
  QuietPressExportV1,
} from "@/lib/migration/types";
import { mcpMutation, type McpMutation } from "@/lib/mcp/mutation-schema";
import { getActiveStorage } from "@/lib/storage/active";
import {
  revalidateAllContent,
  revalidateCommentContent,
  revalidatePostContent,
  revalidatePostVisibility,
  revalidateSettingsContent,
  revalidateTagContent,
} from "@/lib/blog/revalidation";
import type {
  PostStatus,
  PostWithTags,
  PostSummary,
  SiteSettings,
  Tag,
} from "@/lib/types";
import { z } from "zod";
import {
  normalizePostWriteUuid,
  PostWriteError,
  type PostWriteResult,
} from "@/lib/post-write";
import { createHash } from "node:crypto";

export { uploadBlogMediaFromUrl } from "@/lib/blog/media-service";

export interface BlogServiceContext {
  supabase: DataClient;
  resolveStorage?: ResolveStorageProvider;
  userId: string;
}

export interface CreatePostDraftInput {
  request_id: string;
  title: string;
  content_markdown: string;
  excerpt?: string | null;
  cover_image_url?: string | null;
  seo_title?: string | null;
  seo_description?: string | null;
  canonical_url?: string | null;
  noindex?: boolean;
  tag_slugs?: string[];
}

export interface UpdatePostInput {
  id: string;
  request_id: string;
  expected_version: string;
  title?: string;
  content_markdown?: string;
  excerpt?: string | null;
  cover_image_url?: string | null;
  seo_title?: string | null;
  seo_description?: string | null;
  canonical_url?: string | null;
  noindex?: boolean;
  tag_slugs?: string[];
}

function serializePost(post: PostWithTags) {
  return {
    id: post.id,
    title: post.title,
    slug: post.slug,
    excerpt: post.excerpt,
    content_markdown: post.content_markdown,
    cover_image_url: post.cover_image_url,
    status: post.status,
    seo_title: post.seo_title,
    seo_description: post.seo_description,
    canonical_url: post.canonical_url,
    noindex: post.noindex,
    reading_time_minutes: post.reading_time_minutes,
    views_count: post.views_count,
    published_at: post.published_at,
    created_at: post.created_at,
    updated_at: post.updated_at,
    content_version: post.content_version,
    tags: post.tags,
  };
}

function getCommentPostSlug(row: unknown): string | undefined {
  const posts = (
    row as { posts?: { slug?: unknown } | Array<{ slug?: unknown }> } | null
  )?.posts;
  const post = Array.isArray(posts) ? posts[0] : posts;
  return typeof post?.slug === "string" ? post.slug : undefined;
}

async function getAllTags(context: BlogServiceContext): Promise<Tag[]> {
  return createRepositories(context.supabase).tags.list();
}

async function resolveTagIds(
  context: BlogServiceContext,
  slugs: string[] | undefined,
): Promise<string[]> {
  if (!slugs || slugs.length === 0) return [];
  const requested = new Set(slugs.map((slug) => slug.trim()).filter(Boolean));
  const tags = await getAllTags(context);
  const missing = [...requested].filter(
    (slug) => !tags.some((tag) => tag.slug === slug),
  );
  if (missing.length)
    throw new z.ZodError([
      {
        code: z.ZodIssueCode.custom,
        path: ["tag_slugs"],
        message: "Read blog.list_tags and use existing tag slugs.",
      },
    ]);
  return tags.filter((tag) => requested.has(tag.slug)).map((tag) => tag.id);
}

function serializePostReceipt(saved: PostWriteResult, requestId: string) {
  return {
    id: saved.id,
    slug: saved.slug,
    content_version: saved.contentVersion,
    replayed: saved.replayed,
    request_id: requestId,
  };
}

function mcpPostRequestHash(
  editorId: string,
  input: CreatePostDraftInput | UpdatePostInput,
  isNew: boolean,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        version: 1,
        source: "mcp-post-write",
        editorId: normalizePostWriteUuid(editorId),
        isNew,
        postId: normalizePostWriteUuid(
          "id" in input ? input.id : input.request_id,
        ),
        expectedVersion:
          "expected_version" in input
            ? normalizePostWriteUuid(input.expected_version)
            : null,
        fields: {
          title: input.title,
          content_markdown: input.content_markdown,
          excerpt: input.excerpt,
          cover_image_url: input.cover_image_url,
          seo_title: input.seo_title,
          seo_description: input.seo_description,
          canonical_url: input.canonical_url,
          noindex: input.noindex,
          tag_slugs:
            input.tag_slugs === undefined
              ? undefined
              : [
                  ...new Set(
                    input.tag_slugs.map((slug) => slug.trim()).filter(Boolean),
                  ),
                ].sort(),
        },
      }),
    )
    .digest("hex");
}

export async function searchBlogPosts(
  context: BlogServiceContext,
  input: { query?: string; status?: PostStatus | "all"; limit?: number },
): Promise<
  Pick<
    PostSummary,
    | "id"
    | "title"
    | "slug"
    | "excerpt"
    | "status"
    | "published_at"
    | "updated_at"
    | "content_version"
    | "tags"
  >[]
> {
  const query = (input.query || "").trim().toLowerCase();
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);

  const posts = await createRepositories(context.supabase).posts.searchAdmin(
    query,
    input.status,
    limit,
  );

  return posts.map((post) => ({
    id: post.id,
    title: post.title,
    slug: post.slug,
    excerpt: post.excerpt,
    status: post.status,
    published_at: post.published_at,
    updated_at: post.updated_at,
    content_version: post.content_version,
    tags: post.tags,
  }));
}

export async function getBlogPost(
  context: BlogServiceContext,
  input: { id?: string; slug?: string },
) {
  const repos = createRepositories(context.supabase);
  const post = input.id
    ? await repos.posts.getById(normalizePostWriteUuid(input.id))
    : input.slug
      ? await repos.posts.getBySlugAny(input.slug)
      : null;

  return post ? serializePost(post) : null;
}

export async function createBlogPostDraft(
  context: BlogServiceContext,
  input: CreatePostDraftInput,
) {
  z.string().uuid().parse(input.request_id);
  input = { ...input, request_id: normalizePostWriteUuid(input.request_id) };
  const repos = createRepositories(context.supabase);
  const requestHash = mcpPostRequestHash(context.userId, input, true);
  const receipt = await repos.posts.readWriteReceipt(
    context.userId,
    input.request_id,
    requestHash,
  );
  if (receipt) {
    revalidatePostVisibility([receipt.slug]);
    return serializePostReceipt(receipt, input.request_id);
  }
  const [tagIds, slug] = await Promise.all([
    resolveTagIds(context, input.tag_slugs),
    getUniquePostSlug(repos.posts, input.title, input.request_id),
  ]);
  const readingTime = calculateReadingTime(input.content_markdown);

  const saved = await repos.posts.create(
    {
      title: input.title,
      slug,
      excerpt: input.excerpt || null,
      contentMarkdown: input.content_markdown,
      coverImageUrl: input.cover_image_url || null,
      status: "draft",
      seoTitle: input.seo_title || null,
      seoDescription: input.seo_description || null,
      canonicalUrl: input.canonical_url || null,
      noindex: input.noindex ?? false,
      readingTimeMinutes: readingTime,
      publishedAt: null,
      authorId: context.userId,
      tagIds,
    },
    { requestId: input.request_id, requestHash },
  );

  if (saved.replayed) revalidatePostVisibility([saved.slug]);
  else revalidatePostContent(saved.slug);
  return serializePostReceipt(saved, input.request_id);
}

export async function updateBlogPost(
  context: BlogServiceContext,
  input: UpdatePostInput,
) {
  z.object({
    request_id: z.string().uuid(),
    expected_version: z.string().uuid(),
  }).parse(input);
  input = {
    ...input,
    id: normalizePostWriteUuid(input.id),
    request_id: normalizePostWriteUuid(input.request_id),
    expected_version: normalizePostWriteUuid(input.expected_version),
  };
  const repos = createRepositories(context.supabase);
  const requestHash = mcpPostRequestHash(context.userId, input, false);
  const receipt = await repos.posts.readWriteReceipt(
    context.userId,
    input.request_id,
    requestHash,
  );
  if (receipt) {
    revalidatePostVisibility([receipt.slug]);
    if (input.tag_slugs) revalidateTagContent();
    return serializePostReceipt(receipt, input.request_id);
  }
  const existing = await repos.posts.getById(input.id);

  const update: Parameters<typeof repos.posts.saveEdit>[1] = {};

  if (input.title !== undefined) {
    update.title = input.title;
    update.slug = await getUniquePostSlug(repos.posts, input.title, input.id);
  }
  if (input.content_markdown !== undefined) {
    update.contentMarkdown = input.content_markdown;
    update.readingTimeMinutes = calculateReadingTime(input.content_markdown);
  }
  if (input.excerpt !== undefined) update.excerpt = input.excerpt || null;
  if (input.cover_image_url !== undefined)
    update.coverImageUrl = input.cover_image_url || null;
  if (input.seo_title !== undefined) update.seoTitle = input.seo_title || null;
  if (input.seo_description !== undefined)
    update.seoDescription = input.seo_description || null;
  if (input.canonical_url !== undefined)
    update.canonicalUrl = input.canonical_url || null;
  if (input.noindex !== undefined) update.noindex = input.noindex;

  const tagIds = input.tag_slugs
    ? await resolveTagIds(context, input.tag_slugs)
    : null;
  const saved = await repos.posts.saveEdit(
    input.id,
    update,
    context.userId,
    tagIds,
    {
      requestId: input.request_id,
      expectedVersion: input.expected_version,
      requestHash,
    },
  );

  if (saved.replayed || (existing && saved.slug !== existing.slug))
    revalidatePostVisibility([
      saved.slug,
      ...(existing ? [existing.slug] : []),
    ]);
  else revalidatePostContent(saved.slug, existing?.slug);
  if (input.tag_slugs) {
    revalidateTagContent();
  }
  return serializePostReceipt(saved, input.request_id);
}

// Receipts contain only the result identity. Do not make a permanent second
// copy of post bodies or site settings just to acknowledge a lost response.
const mutationReceipt = z.union([
  z.object({
    code: z.enum(["REQUEST_ID_REUSED", "POST_CONFLICT", "POST_NOT_FOUND"]),
  }),
  z.object({
    slug: z.string().nullable(),
    content_version: z.string().uuid().nullable(),
    replayed: z.boolean(),
  }),
]);

export async function runConfirmedMutation(
  context: BlogServiceContext,
  clientId: string,
  key: string,
  input: McpMutation,
) {
  const command = mcpMutation.parse(input);
  // The schema emits named properties in a stable order. social_links is the
  // sole free-form dictionary, whose order must not change request identity.
  if (command.action === "update_site_settings" && command.patch.social_links) {
    const links = command.patch.social_links;
    command.patch.social_links = Object.fromEntries(
      Object.keys(links)
        .sort()
        .map((k) => [k, links[k]]),
    );
  }
  const hash = (value: unknown) =>
    createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const { data, error } = await context.supabase.rpc(
    "quietpress_mcp_mutation",
    {
      editor_id: context.userId,
      operation_id: hash(["mcp-mutation-v1", clientId, command.action, key]),
      request_hash: hash(command),
      command,
    },
  );
  const result = mutationReceipt.safeParse(data);
  if (error || !result.success)
    throw new Error("Unable to confirm MCP operation");
  const receipt = result.data;
  if ("code" in receipt) throw new PostWriteError(receipt.code);
  const { replayed, slug, content_version } = receipt;
  // Repeat invalidation even on replay: the original commit may have succeeded
  // without the first process ever receiving its acknowledgement.
  if (command.action === "update_site_settings") {
    revalidateSettingsContent();
    return { id: "main", ...command.patch, replayed };
  }
  const { id, action } = command;
  if (action === "delete_comment") {
    revalidateCommentContent(slug);
    return { id, deleted: true, replayed };
  }
  if (action === "delete_tag") {
    revalidateTagContent(slug);
    return { id, deleted: true, slug, replayed };
  }
  if (!slug) throw new Error("Missing post operation slug");
  revalidatePostVisibility([slug]);
  if (action === "delete_post") return { id, deleted: true, replayed };
  if (!content_version) throw new Error("Missing post operation version");
  return {
    id,
    slug,
    status: action === "publish_post" ? "published" : "archived",
    content_version,
    replayed,
  };
}

export async function manageBlogTag(
  context: BlogServiceContext,
  input: { action: "create" | "update"; id?: string; name: string },
) {
  const repos = createRepositories(context.supabase);

  if (input.action === "create") {
    if (!input.name) throw new Error("Tag name is required");
    const tag = await repos.tags.create(input.name, slugify(input.name));
    revalidateTagContent(tag.slug);
    return tag;
  }

  if (!input.id) throw new Error("Tag id is required");
  const tag = await repos.tags.update(
    input.id,
    input.name,
    slugify(input.name),
  );
  revalidateTagContent(tag.slug);
  return tag;
}

export async function listBlogTags(context: BlogServiceContext) {
  return getAllTags(context);
}

export async function moderateBlogComment(
  context: BlogServiceContext,
  input: { id: string; action: "approve" | "spam" },
) {
  const status = input.action === "approve" ? "approved" : "spam";
  const { data, error } = await context.supabase
    .from("comments")
    .update({ status })
    .eq("id", input.id)
    .select(
      "id, post_id, parent_id, author_name, content, status, created_at, posts(slug)",
    )
    .single();

  if (error) throw new Error(error.message);
  const postSlug = getCommentPostSlug(data);
  revalidateCommentContent(postSlug);
  return data;
}

export async function listBlogComments(
  context: BlogServiceContext,
  input: { status?: "pending" | "approved" | "spam"; limit?: number },
) {
  let query = context.supabase
    .from("comments")
    .select(
      "id, post_id, parent_id, author_name, content, status, created_at, posts(title, slug)",
    )
    .order("created_at", { ascending: false })
    .limit(Math.min(Math.max(input.limit ?? 50, 1), 100));

  if (input.status) {
    query = query.eq("status", input.status);
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data || [];
}

export async function getBlogSettings(
  context: BlogServiceContext,
): Promise<SiteSettings | null> {
  return createRepositories(context.supabase).settings.get();
}

export async function listBlogMedia(context: BlogServiceContext) {
  const activeStorage = await getActiveStorage(
    context.supabase,
    context.resolveStorage,
  );
  if (!activeStorage.provider.listFiles) {
    return {
      provider: activeStorage.providerName,
      files: [],
      message: "The active storage provider does not support listing files.",
    };
  }

  return {
    provider: activeStorage.providerName,
    files: await activeStorage.provider.listFiles(),
  };
}

export async function exportBlogMigrationPackage(context: BlogServiceContext) {
  return createQuietPressExport(context.supabase, context.resolveStorage);
}

export async function previewBlogMigrationPackage(
  context: BlogServiceContext,
  migrationPackage: QuietPressExportV1,
) {
  return createMigrationPreview(context.supabase, migrationPackage);
}

export async function importBlogMigrationPackage(
  context: BlogServiceContext,
  migrationPackage: QuietPressExportV1,
  options: MigrationImportOptions,
  operationId: string,
) {
  const result = await importQuietPressPackage(
    context.supabase,
    migrationPackage,
    options,
    context.resolveStorage,
    { operationId, editorId: context.userId },
  );
  revalidateAllContent();
  return result;
}

const metric = z.number().int().nonnegative().safe();
const analyticsTotals = z.object({
  posts: metric,
  published: metric,
  draft: metric,
  archived: metric,
  scheduled: metric,
  total_views: metric,
  comments: metric,
  pending: metric,
  approved: metric,
  spam: metric,
});

export async function getBlogAnalyticsSummary(context: BlogServiceContext) {
  const [{ data, error }, settings] = await Promise.all([
    context.supabase.rpc("quietpress_mcp_analytics"),
    getBlogSettings(context),
  ]);
  const totals = analyticsTotals.safeParse(data);
  if (error || !settings || !totals.success)
    throw new Error("Analytics unavailable");
  const {
    posts,
    published,
    draft,
    archived,
    scheduled,
    total_views,
    comments,
    pending,
    approved,
    spam,
  } = totals.data;
  return {
    posts: { total: posts, published, draft, archived, scheduled, total_views },
    comments: { total: comments, pending, approved, spam },
    settings: {
      site_name: settings.site_name,
      base_url: settings.base_url,
      comments_enabled: settings.comments_enabled,
    },
  };
}
