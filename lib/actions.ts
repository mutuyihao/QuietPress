"use server";

import { getDefaultSiteUrl } from "@/lib/env";
import {
  isSupportedCover,
  unsupportedCoverMessage,
} from "@/lib/storage/media-url";
import { cookies, headers } from "next/headers";
import { createClient as createSupabaseSessionClient } from "@/lib/supabase/server";
import { getInstallationConfig } from "@/lib/install/config";
import { getApplicationExecutor } from "@/lib/db/application";
import {
  OWNER_SESSION_COOKIE,
  changeOwnerPassword,
  ownerSessionCookie,
} from "@/lib/auth/owner";
import { revalidatePath, revalidateTag } from "next/cache";
import type { DataClient } from "@/lib/db/data-client";
import { requireAdmin } from "@/lib/admin-auth";
import { createRepositories } from "@/lib/db";
import { slugify, calculateReadingTime } from "@/lib/blog-utils";
import { getUniquePostSlug } from "@/lib/post-slugs";
import {
  createPostSchema,
  updatePostSchema,
  tagNameSchema,
  siteSettingsSchema,
  storageSettingsSchema,
  adminPasswordSchema,
} from "@/lib/validation";
import {
  getStorageProviderEnvironmentStatus,
  resetStorageProvider,
} from "@/lib/storage";
import { logAdminAction } from "@/lib/audit-log";
import {
  revalidatePostContent,
  revalidatePostVisibility,
  revalidateSettingsContent,
  revalidateTagContent,
} from "@/lib/blog/revalidation";
import type { PostStatus, PostWithTags } from "@/lib/types";
import { logger } from "@/lib/logger";
import { z } from "zod";
import { PostWriteError } from "@/lib/post-write";
import {
  selectedPostsSchema,
  type SelectedPost,
  type PostOperation,
  type PostMutation,
} from "@/lib/db/selected-posts";

type ActionResult<T extends object = Record<string, never>> =
  | ({ success: true } & T)
  | { success: false; error: string; code?: string; invalidTagIds?: string[] };
type ActionFailure = Extract<ActionResult, { success: false }>;

async function getAdminRepos() {
  const { supabase, user } = await requireAdmin();
  return { supabase, repos: createRepositories(supabase), userId: user.id };
}

function validationError(errors: { message: string }[]): ActionFailure {
  return {
    success: false,
    error: errors.map((error) => error.message).join("；"),
    code: "VALIDATION_ERROR",
  };
}

function getActionError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

async function runAction<T extends object>(
  operation: () => Promise<ActionResult<T>>,
  fallback: string,
): Promise<ActionResult<T>> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof PostWriteError) {
      return {
        success: false,
        error: error.message,
        code: error.code,
        ...(error.invalidTagIds ? { invalidTagIds: error.invalidTagIds } : {}),
      };
    }
    logger.error("server action failed", {
      actionMessage: fallback,
      err: error,
    });
    return { success: false, error: getActionError(error, fallback) };
  }
}

async function auditAdminAction(
  supabase: DataClient,
  userId: string,
  action: string,
  entityType: string,
  entityId?: string | null,
  metadata?: Record<string, unknown>,
) {
  await logAdminAction(supabase, {
    userId,
    action,
    entityType,
    entityId,
    metadata,
  });
}

function editorPublicationTime(status: PostStatus | undefined, form: FormData) {
  const input = form.get("published_at");
  if (status === "scheduled") {
    const parsed = z.string().datetime({ offset: true }).safeParse(input);
    if (!parsed.success || !Number.isFinite(Date.parse(parsed.data)))
      throw new PostWriteError("INVALID_SCHEDULE");
    return new Date(parsed.data).toISOString();
  }
  if (input === "" && (status === "draft" || status === "archived"))
    return null;
  if (input !== null) throw new PostWriteError("INVALID_SCHEDULE");
  return undefined;
}

export async function createPost(formData: FormData) {
  return runAction(async () => {
    const { supabase, repos, userId } = await getAdminRepos();
    const request = z.string().uuid().safeParse(formData.get("request_id"));
    if (!request.success)
      return {
        success: false,
        error: "缺少有效的保存请求标识，请刷新编辑器后重试。",
        code: "INVALID_REQUEST",
      };

    const raw = {
      title: formData.get("title") as string,
      content_markdown: formData.get("content_markdown") as string,
      excerpt: formData.get("excerpt") as string,
      status: formData.get("status") as PostStatus,
      cover_image_url: formData.get("cover_image_url") as string,
      seo_title: formData.get("seo_title") as string,
      seo_description: formData.get("seo_description") as string,
      canonical_url: formData.get("canonical_url") as string,
      noindex: formData.get("noindex") === "true",
      tags: formData.getAll("tags") as string[],
    };

    const parsed = createPostSchema.safeParse(raw);
    if (!parsed.success) return validationError(parsed.error.errors);

    const {
      title,
      content_markdown,
      excerpt,
      status,
      cover_image_url,
      seo_title,
      seo_description,
      canonical_url,
      noindex,
      tags: tagIds,
    } = parsed.data;
    if (
      cover_image_url &&
      !isSupportedCover(cover_image_url, getDefaultSiteUrl())
    )
      return validationError([{ message: unsupportedCoverMessage }]);
    const slug = await getUniquePostSlug(repos.posts, title ?? "");
    const reading_time_minutes = calculateReadingTime(content_markdown);
    const scheduledAt = editorPublicationTime(status, formData);
    const published_at =
      status === "published" ? new Date().toISOString() : (scheduledAt ?? null);

    const saved = await repos.posts.create(
      {
        title,
        slug,
        excerpt: excerpt || null,
        contentMarkdown: content_markdown,
        coverImageUrl: cover_image_url || null,
        status,
        seoTitle: seo_title || null,
        seoDescription: seo_description || null,
        canonicalUrl: canonical_url || null,
        noindex,
        readingTimeMinutes: reading_time_minutes,
        publishedAt: published_at,
        authorId: userId,
        tagIds,
      },
      { requestId: request.data },
    );
    const postId = saved.id;

    await auditAdminAction(supabase, userId, "create", "post", postId, {
      slug: saved.slug,
      status,
    });
    if (saved.replayed || status === "published")
      revalidatePostVisibility([saved.slug]);
    else revalidatePostContent(saved.slug);

    return {
      success: true,
      postId,
      contentVersion: saved.contentVersion,
      slug: saved.slug,
      replayed: saved.replayed,
    };
  }, "创建文章失败");
}

export async function updatePost(postId: string, formData: FormData) {
  return runAction(async () => {
    const { supabase, repos, userId } = await getAdminRepos();
    const request = z
      .object({
        requestId: z.string().uuid(),
        expectedVersion: z.string().uuid(),
      })
      .safeParse({
        requestId: formData.get("request_id"),
        expectedVersion: formData.get("expected_version"),
      });
    if (!request.success)
      return {
        success: false,
        error: "缺少有效的文章版本，请保留本地草稿并重新打开文章。",
        code: "INVALID_REQUEST",
      };

    const raw = {
      title: formData.get("title") as string,
      content_markdown: formData.get("content_markdown") as string,
      excerpt: formData.get("excerpt") as string,
      status: formData.get("status") ?? undefined,
      cover_image_url: formData.get("cover_image_url") as string,
      seo_title: formData.get("seo_title") as string,
      seo_description: formData.get("seo_description") as string,
      canonical_url: formData.get("canonical_url") as string,
      noindex: formData.get("noindex") === "true",
      tags: formData.getAll("tags") as string[],
    };

    const parsed = updatePostSchema.safeParse(raw);
    if (!parsed.success) return validationError(parsed.error.errors);

    const {
      title,
      content_markdown,
      excerpt,
      status,
      cover_image_url,
      seo_title,
      seo_description,
      canonical_url,
      noindex,
      tags: tagIds,
    } = parsed.data;
    const existingPost = await repos.posts.getById(postId);
    if (
      cover_image_url &&
      cover_image_url !== existingPost?.cover_image_url &&
      !isSupportedCover(cover_image_url, getDefaultSiteUrl())
    )
      return validationError([{ message: unsupportedCoverMessage }]);
    const slug = await getUniquePostSlug(repos.posts, title, postId);
    const previousSlug = existingPost?.slug;
    const slugChanged = previousSlug !== undefined && slug !== previousSlug;
    const reading_time_minutes = calculateReadingTime(content_markdown);

    const saved = await repos.posts.saveEdit(
      postId,
      {
        title,
        slug,
        excerpt: excerpt || null,
        contentMarkdown: content_markdown,
        coverImageUrl: cover_image_url || null,
        status,
        seoTitle: seo_title || null,
        seoDescription: seo_description || null,
        canonicalUrl: canonical_url || null,
        noindex,
        readingTimeMinutes: reading_time_minutes,
        publishedAt: editorPublicationTime(status, formData),
      },
      userId,
      tagIds ?? [],
      request.data,
    );

    await auditAdminAction(supabase, userId, "update", "post", postId, {
      previousSlug: slugChanged ? previousSlug : undefined,
      slug: saved.slug,
      status,
    });
    if (
      slugChanged ||
      saved.replayed ||
      (status !== undefined && status !== existingPost?.status)
    ) {
      revalidatePostVisibility([
        saved.slug,
        ...(previousSlug ? [previousSlug] : []),
      ]);
    } else {
      revalidatePostContent(saved.slug, previousSlug);
    }

    return {
      success: true,
      postId: saved.id,
      contentVersion: saved.contentVersion,
      slug: saved.slug,
      replayed: saved.replayed,
    };
  }, "更新文章失败");
}

export async function readPostForConflict(postId: string) {
  return runAction<{ post: PostWithTags }>(async () => {
    const { repos } = await getAdminRepos();
    const post = await repos.posts.getById(postId);
    if (!post)
      return {
        success: false,
        error: "文章已不存在，请保留本地草稿。",
        code: "POST_NOT_FOUND",
      };
    return { success: true, post };
  }, "无法获取最新文章，请保留本地草稿后重试。");
}

export async function deletePost(postId: string, expectedVersion: string) {
  return runAction<object>(async () => {
    const { supabase, repos, userId } = await getAdminRepos();
    const targets = selectedPostsSchema.safeParse([
      { id: postId, expectedVersion },
    ]);
    if (!targets.success)
      return {
        success: false,
        code: "INVALID_REQUEST",
        error: "缺少文章版本，请重新打开文章。",
      };
    const [result] = await repos.posts.mutateSelected(targets.data, "delete");
    if (result.outcome !== "changed")
      throw new PostWriteError(
        result.outcome === "missing" ? "POST_NOT_FOUND" : "POST_CONFLICT",
      );

    await auditAdminAction(supabase, userId, "delete", "post", postId, {
      slug: result.slug,
    });
    revalidatePostVisibility([result.slug]);
    return { success: true };
  }, "删除文章失败");
}

export async function createTag(name: string) {
  return runAction(async () => {
    const { supabase, repos, userId } = await getAdminRepos();
    const parsed = tagNameSchema.safeParse({ name });
    if (!parsed.success) return validationError(parsed.error.errors);

    const slug = slugify(parsed.data.name);
    const tag = await repos.tags.create(parsed.data.name, slug);

    await auditAdminAction(supabase, userId, "create", "tag", tag.id, {
      slug,
      name: tag.name,
    });
    revalidateTagContent(slug);

    return { success: true, tag };
  }, "创建标签失败");
}

export async function deleteTag(tagId: string) {
  return runAction(async () => {
    const { supabase, repos, userId } = await getAdminRepos();
    const { slug } = await repos.tags.delete(tagId);

    await auditAdminAction(supabase, userId, "delete", "tag", tagId, { slug });
    revalidateTagContent(slug);

    return { success: true };
  }, "删除标签失败");
}

export async function updateTag(tagId: string, name: string) {
  return runAction(async () => {
    const { supabase, repos, userId } = await getAdminRepos();
    const parsed = tagNameSchema.safeParse({ name });
    if (!parsed.success) return validationError(parsed.error.errors);

    const slug = slugify(parsed.data.name);
    const tag = await repos.tags.update(tagId, parsed.data.name, slug);

    await auditAdminAction(supabase, userId, "update", "tag", tagId, {
      slug,
      name: tag.name,
    });
    revalidateTagContent(tag?.slug);

    return { success: true, tag };
  }, "更新标签失败");
}

export async function updateSiteSettings(formData: FormData) {
  return runAction(async () => {
    const { supabase, repos, userId } = await getAdminRepos();

    const raw = {
      site_name: formData.get("site_name") as string,
      site_description: formData.get("site_description") as string,
      base_url: formData.get("base_url") as string,
      author_name: formData.get("author_name") as string,
      default_og_image_url: formData.get("default_og_image_url") as string,
      comments_enabled: formData.has("comments_enabled")
        ? formData.get("comments_enabled") === "true"
        : true,
      image_upload_max_size_mb:
        formData.get("image_upload_max_size_mb") ?? "10",
      image_compression_enabled: formData.has("image_compression_enabled")
        ? formData.get("image_compression_enabled") === "true"
        : true,
      image_compression_quality:
        formData.get("image_compression_quality") ?? "82",
      image_max_width: formData.get("image_max_width") ?? "1920",
      image_max_height: formData.get("image_max_height") ?? "1920",
      about_content: formData.get("about_content") as string,
      social_twitter: formData.get("social_twitter") as string,
      social_github: formData.get("social_github") as string,
      social_linkedin: formData.get("social_linkedin") as string,
      social_instagram: formData.get("social_instagram") as string,
    };

    const parsed = siteSettingsSchema.safeParse(raw);
    if (!parsed.success) return validationError(parsed.error.errors);

    const {
      site_name,
      site_description,
      base_url,
      author_name,
      default_og_image_url,
      comments_enabled,
      image_upload_max_size_mb,
      image_compression_enabled,
      image_compression_quality,
      image_max_width,
      image_max_height,
      about_content,
      social_twitter,
      social_github,
      social_linkedin,
      social_instagram,
    } = parsed.data;

    const social_links: Record<string, string> = {};
    if (social_twitter) social_links.twitter = social_twitter;
    if (social_github) social_links.github = social_github;
    if (social_linkedin) social_links.linkedin = social_linkedin;
    if (social_instagram) social_links.instagram = social_instagram;

    await repos.settings.upsert({
      site_name,
      site_description,
      base_url: base_url || null,
      author_name,
      default_og_image_url: default_og_image_url || null,
      comments_enabled,
      image_upload_max_size_mb,
      image_compression_enabled,
      image_compression_quality,
      image_max_width,
      image_max_height,
      social_links,
      about_content,
      updated_at: new Date().toISOString(),
    });

    await auditAdminAction(supabase, userId, "update", "site_settings");
    revalidateSettingsContent();

    return { success: true };
  }, "更新站点设置失败");
}

export async function updateStorageSettings(formData: FormData) {
  return runAction(async () => {
    const { supabase, repos, userId } = await getAdminRepos();

    const raw = {
      storage_provider: formData.get("storage_provider") ?? "supabase",
      storage_quota_mb: formData.get("storage_quota_mb") ?? "0",
    };

    const parsed = storageSettingsSchema.safeParse(raw);
    if (!parsed.success) return validationError(parsed.error.errors);

    const { storage_provider, storage_quota_mb } = parsed.data;
    const envStatus = getStorageProviderEnvironmentStatus(storage_provider);

    if (!envStatus.configured) {
      return {
        success: false,
        error: `当前 ${envStatus.label} 还缺少环境变量：${envStatus.missingEnv.join(", ")}`,
      };
    }

    await repos.settings.upsert({
      storage_provider,
      storage_quota_mb: storage_quota_mb > 0 ? storage_quota_mb : null,
      updated_at: new Date().toISOString(),
    });

    await auditAdminAction(
      supabase,
      userId,
      "update",
      "storage_settings",
      null,
      {
        storageProvider: storage_provider,
        storageQuotaMb: storage_quota_mb,
      },
    );
    resetStorageProvider();
    revalidatePath("/admin/storage");
    revalidatePath("/admin/posts/new");
    revalidatePath("/admin/posts/[id]", "page");
    revalidateTag("settings", "max");

    return { success: true };
  }, "更新存储设置失败");
}

export async function updateAdminPassword(formData: FormData) {
  return runAction(async () => {
    const { supabase, user } = await requireAdmin();

    const parsed = adminPasswordSchema.safeParse({
      current_password: formData.get("current_password"),
      new_password: formData.get("new_password"),
      confirm_password: formData.get("confirm_password"),
    });

    if (!parsed.success) return validationError(parsed.error.errors);

    if (!user.email) {
      return { success: false, error: "当前用户没有邮箱地址。" };
    }

    const { current_password, new_password } = parsed.data;
    const config = getInstallationConfig();
    if (config && config.provider !== "supabase") {
      const store = await cookies();
      const nextToken = await changeOwnerPassword(
        getApplicationExecutor(config),
        store.get(OWNER_SESSION_COOKIE)?.value,
        current_password,
        new_password,
      );
      if (!nextToken)
        return { success: false, error: "当前密码不正确或登录已过期。" };
      const origin = (await headers()).get("origin");
      const secure = config.siteUrl
        ? new URL(config.siteUrl).protocol === "https:"
        : origin
          ? new URL(origin).protocol === "https:"
          : process.env.NODE_ENV === "production";
      store.set(ownerSessionCookie(nextToken, secure));
    } else {
      const { auth } = await createSupabaseSessionClient();
      const { data: signInData, error: signInError } =
        await auth.signInWithPassword({
          email: user.email,
          password: current_password,
        });

      if (signInError || !signInData.user) {
        return { success: false, error: "当前密码不正确。" };
      }

      const nextMetadata = {
        ...(signInData.user.user_metadata || user.user_metadata || {}),
        must_change_password: false,
      };
      const { error: updateError } = await auth.updateUser({
        password: new_password,
        data: nextMetadata,
      });

      if (updateError) {
        return { success: false, error: updateError.message };
      }
    }

    await auditAdminAction(
      supabase,
      user.id,
      "update",
      "admin_password",
      user.id,
    );
    revalidatePath("/admin", "layout");
    revalidatePath("/admin/account");

    return { success: true };
  }, "更新管理员密码失败");
}

async function applySelectedPosts(
  targets: SelectedPost[],
  operation: PostOperation,
) {
  return runAction<{
    count: number;
    skipped: Extract<PostMutation, { outcome: "conflict" | "missing" }>[];
  }>(async () => {
    const { supabase, repos, userId } = await getAdminRepos();
    const parsed = selectedPostsSchema.safeParse(targets);
    if (!parsed.success)
      return {
        success: false,
        code: "INVALID_REQUEST",
        error: "文章版本或操作无效，请刷新列表后重新选择。",
      };

    const results = await repos.posts.mutateSelected(parsed.data, operation);
    const changed = results.filter((post) => post.outcome === "changed");
    const skipped = results.filter(
      (post) => post.outcome === "missing" || post.outcome === "conflict",
    );
    if (results.length) {
      await auditAdminAction(
        supabase,
        userId,
        operation === "delete" ? "batch_delete" : "batch_update_status",
        "post",
        null,
        {
          postIds: changed.map((post) => post.id),
          ...(operation === "delete" ? {} : { status: operation }),
          count: changed.length,
          skipped,
        },
      );
      revalidatePostVisibility(changed.map((post) => post.slug));
    }
    return { success: true, count: changed.length, skipped };
  }, "批量操作失败");
}

export async function batchUpdatePosts(
  targets: SelectedPost[],
  status: "published" | "archived",
) {
  if (status !== "published" && status !== "archived")
    return { success: false as const, error: "无效的文章状态。" };
  return applySelectedPosts(targets, status);
}

export async function batchDeletePosts(targets: SelectedPost[]) {
  return applySelectedPosts(targets, "delete");
}
