import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { getAdminSession } from "@/lib/admin-auth";
import {
  apiError,
  apiInternalError,
  apiOk,
  withApiRoute,
} from "@/lib/api-response";
import { enforceAdminRateLimit } from "@/lib/admin-rate-limit";
import { isUuid, readJsonObject } from "@/lib/api-request";
import { logAdminAction } from "@/lib/audit-log";
import { revalidatePostContent } from "@/lib/blog/revalidation";
import { calculateReadingTime } from "@/lib/blog-utils";
import { validateSameOriginRequest } from "@/lib/csrf";
import { createRepositories } from "@/lib/db";
import type { DataClient } from "@/lib/db/data-client";
import { getUniquePostSlug } from "@/lib/post-slugs";
import { PostWriteError } from "@/lib/post-write";
import { createPostSchema } from "@/lib/validation";

const privateResponse = { headers: { "Cache-Control": "private, no-store" } };

async function authorize() {
  const session = await getAdminSession();
  if (!session) return { error: apiError("UNAUTHORIZED", "Unauthorized", 401) };
  const error = await enforceAdminRateLimit(session.user.id, {
    scope: "admin-revisions",
    windowMs: 60_000,
    maxRequests: 120,
    message: "修订请求过于频繁，请稍后重试。",
  });
  return error ? { error } : { session };
}

function getRevision(db: DataClient, postId: string, revisionId: string) {
  return db
    .from("post_revisions")
    .select("id,title,excerpt,content_markdown,created_at")
    .eq("post_id", postId)
    .eq("id", revisionId)
    .maybeSingle();
}

function unavailable() {
  return apiError(
    "REVISION_NOT_FOUND",
    "未找到这条修订，请重新打开修订历史。",
    404,
  );
}

export const GET = withApiRoute(
  "admin.revisions.GET",
  async (request: NextRequest) => {
    const auth = await authorize();
    if (auth.error) return auth.error;
    const { supabase } = auth.session;
    const { searchParams } = request.nextUrl;
    const postId = searchParams.get("postId");
    const revisionId = searchParams.get("revisionId");

    if (!isUuid(postId) || (revisionId !== null && !isUuid(revisionId)))
      return apiError("INVALID_POST_ID", "文章或修订标识无效。", 400);

    try {
      if (revisionId) {
        const { data, error } = await getRevision(supabase, postId, revisionId);
        if (error) throw error;
        return data
          ? apiOk({ revision: data }, privateResponse)
          : unavailable();
      }
      // Keep the original API for existing callers. The panel fetches one body
      // at a time, even for posts with 50 large revisions.
      const { data: revisions, error } = await supabase
        .from("post_revisions")
        .select(
          searchParams.get("view") === "list" ? "id,title,created_at" : "*",
        )
        .eq("post_id", postId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(50);
      if (error?.code === "42P01")
        return apiOk(
          { revisions: [], message: "请先执行修订历史的数据库迁移。" },
          privateResponse,
        );
      if (error) throw error;
      return apiOk({ revisions: revisions || [] }, privateResponse);
    } catch (err: unknown) {
      return apiInternalError("REVISIONS_LOAD_FAILED", err);
    }
  },
);

export const POST = withApiRoute(
  "admin.revisions.POST",
  async (request: NextRequest) => {
    const csrf = validateSameOriginRequest(request);
    if (csrf) return csrf;
    const auth = await authorize();
    if (auth.error) return auth.error;
    const { supabase, user } = auth.session;
    const { postId, revisionId, requestId } =
      (await readJsonObject(request)) ?? {};
    if (!isUuid(postId) || !isUuid(revisionId) || !isUuid(requestId))
      return apiError(
        "INVALID_REVISION_REQUEST",
        "文章、修订或请求标识无效。",
        400,
      );

    try {
      const { posts } = createRepositories(supabase);
      // The immutable source revision identifies this copy operation. A retry
      // still has its receipt even if retention trimmed the original revision.
      const requestHash = createHash("sha256")
        .update(
          JSON.stringify(["revision-draft-v1", user.id, postId, revisionId]),
        )
        .digest("hex");
      let saved = await posts.readWriteReceipt(user.id, requestId, requestHash);
      if (!saved) {
        const { data, error } = await getRevision(supabase, postId, revisionId);
        if (error) throw error;
        if (!data) return unavailable();
        const source = createPostSchema
          .pick({ title: true, excerpt: true, content_markdown: true })
          .safeParse({ ...data, excerpt: data.excerpt ?? "" });
        if (!source.success)
          return apiError(
            "INVALID_REVISION",
            "这条修订的内容不符合当前文章格式，无法新建草稿。",
            422,
          );
        const { title, excerpt, content_markdown } = source.data;
        saved = await posts.create(
          {
            title,
            excerpt: excerpt || null,
            contentMarkdown: content_markdown,
            slug: await getUniquePostSlug(posts, title),
            status: "draft",
            publishedAt: null,
            authorId: user.id,
            tagIds: [],
            readingTimeMinutes: calculateReadingTime(content_markdown),
            coverImageUrl: null,
            seoTitle: null,
            seoDescription: null,
            canonicalUrl: null,
            noindex: false,
          },
          { requestId, requestHash },
        );
      }

      if (saved.replayed) {
        const { data: copy, error } = await supabase
          .from("posts")
          .select("id,status,content_version")
          .eq("id", saved.id)
          .maybeSingle();
        if (error) throw error;
        if (
          !copy ||
          copy.status !== "draft" ||
          copy.content_version !== saved.contentVersion
        )
          return apiError(
            "REVISION_COPY_CHANGED",
            "此前创建的副本已变更或删除，请在文章列表核对。",
            409,
          );
      } else {
        await logAdminAction(supabase, {
          action: "restore_revision_as_draft",
          entityType: "post",
          entityId: saved.id,
          userId: user.id,
          metadata: { postId, revisionId },
          request,
        });
      }
      revalidatePostContent(saved.slug);
      return apiOk(
        { postId: saved.id, replayed: saved.replayed },
        privateResponse,
      );
    } catch (error) {
      if (error instanceof PostWriteError)
        return apiError(error.code, error.message, 409);
      return apiInternalError(
        "REVISION_DRAFT_FAILED",
        error,
        "创建结果暂时无法确认，请重试以核对原请求。",
      );
    }
  },
);
