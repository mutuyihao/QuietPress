import { requireAdmin } from "@/lib/admin-auth";
import { createRepositories } from "@/lib/db";
import type { PostWithTags, PostSummary, Tag, SiteSettings } from "@/lib/types";
import type { AdminPostFilters, AdminPostPage } from "@/lib/db/types";

export interface AdminPostSummary {
  totalPosts: number;
  totalViews: number;
  draftsCount: number;
  totalTags: number;
  topPosts: Pick<PostSummary, "id" | "title" | "slug" | "views_count">[];
}

interface AdminPostSummaryRpc {
  totalPosts?: unknown;
  totalViews?: unknown;
  draftsCount?: unknown;
  totalTags?: unknown;
  topPosts?: unknown;
}

async function getAdminRepos() {
  const { supabase } = await requireAdmin();
  return createRepositories(supabase);
}

export async function getAllPostsAdmin(
  page = 1,
  pageSize = 50,
  filters: AdminPostFilters = {},
): Promise<AdminPostPage> {
  const { posts } = await getAdminRepos();
  return posts.listAdmin(page, pageSize, filters);
}

export async function getAdminPostSummary(): Promise<AdminPostSummary> {
  const { supabase } = await requireAdmin();
  const { data, error } = await supabase.rpc("get_admin_post_summary");

  if (error) throw new Error(error.message);
  const summary = data as AdminPostSummaryRpc | null;
  if (
    !summary ||
    ![
      summary.totalPosts,
      summary.totalViews,
      summary.draftsCount,
      summary.totalTags,
    ].every(
      (value) =>
        typeof value === "number" && Number.isSafeInteger(value) && value >= 0,
    ) ||
    !Array.isArray(summary.topPosts)
  )
    throw new Error("Invalid admin post summary response");
  const topPosts = summary.topPosts.map((value: unknown) => {
    if (!value || typeof value !== "object")
      throw new Error("Invalid admin post summary response");
    const post = value as Record<string, unknown>;
    if (
      typeof post.id !== "string" ||
      typeof post.title !== "string" ||
      typeof post.slug !== "string" ||
      typeof post.views_count !== "number" ||
      !Number.isSafeInteger(post.views_count) ||
      post.views_count < 0
    )
      throw new Error("Invalid admin post summary response");
    // SQLite rows have null prototypes; client component props must be plain objects.
    return {
      id: post.id,
      title: post.title,
      slug: post.slug,
      views_count: post.views_count,
    };
  });
  return {
    totalPosts: summary.totalPosts as number,
    totalViews: summary.totalViews as number,
    draftsCount: summary.draftsCount as number,
    totalTags: summary.totalTags as number,
    topPosts,
  };
}

export async function getPostByIdAdmin(
  id: string,
): Promise<PostWithTags | null> {
  const { posts } = await getAdminRepos();
  return posts.getById(id);
}

export async function getAllTagsAdmin(): Promise<Tag[]> {
  const { tags } = await getAdminRepos();
  return tags.list();
}

export async function getSiteSettingsAdmin(): Promise<SiteSettings | null> {
  const { settings } = await getAdminRepos();
  return settings.get();
}
