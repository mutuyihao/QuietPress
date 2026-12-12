"use client";

import { type ReactNode, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { BookOpen } from "lucide-react";
import { toast } from "@/components/ui/lazy-toast";
import type { MDXEditorMethods } from "@mdxeditor/editor";
import {
  createPost,
  deletePost,
  readPostForConflict,
  updatePost,
} from "@/lib/actions";
import type { PostStatus, PostWithTags, Tag } from "@/lib/types";
import type { StoredFile } from "@/lib/storage";
import {
  DEFAULT_IMAGE_UPLOAD_CONFIG,
  type ImageUploadConfig,
} from "@/lib/image-upload-config";
import { useLocalDraft } from "@/hooks/use-local-draft";
import type { PostDraftValues } from "@/lib/local-post-draft";
import { scheduleInstant } from "@/lib/post-schedule";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MediaPickerDialog } from "@/components/media-picker-dialog";
import { CoverPanel } from "@/components/post-editor/cover-panel";
import { PublishPanel } from "@/components/post-editor/publish-panel";
import { SeoPanel } from "@/components/post-editor/seo-panel";
import { TagsPanel } from "@/components/post-editor/tags-panel";
import { RichMarkdownEditor } from "@/components/rich-markdown-editor";
import { Textarea } from "@/components/ui/textarea";

interface PostEditorProps {
  post?: PostWithTags;
  allTags: Tag[];
  uploadConfig?: ImageUploadConfig;
  siteUrl?: string;
  cronConfigured?: boolean;
  children?: ReactNode;
}

function postDraftValues(post: PostWithTags): PostDraftValues {
  return {
    title: post.title,
    content: post.content_markdown,
    excerpt: post.excerpt ?? "",
    coverImageUrl: post.cover_image_url ?? "",
    selectedTags: post.tags.map((tag) => tag.id),
    status: post.status,
    ...(post.status === "scheduled"
      ? { scheduledAt: scheduleInstant(post.published_at) }
      : {}),
    seoTitle: post.seo_title ?? "",
    seoDescription: post.seo_description ?? "",
    canonicalUrl: post.canonical_url ?? "",
    noindex: post.noindex,
  };
}

export function PostEditor({
  post,
  allTags,
  uploadConfig = DEFAULT_IMAGE_UPLOAD_CONFIG,
  siteUrl,
  cronConfigured = false,
  children,
}: PostEditorProps) {
  const router = useRouter();
  const editorRef = useRef<MDXEditorMethods>(null);
  const [isPending, startTransition] = useTransition();
  const [showSeo, setShowSeo] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [showCheatsheet, setShowCheatsheet] = useState(false);
  const [mediaPickerOpen, setMediaPickerOpen] = useState(false);
  const [reviewPost, setReviewPost] = useState<PostWithTags | null>(null);
  const [reviewAcknowledged, setReviewAcknowledged] = useState(false);
  const [reviewLoading, setReviewLoading] = useState(false);

  const [title, setTitle] = useState(post?.title || "");
  const [content, setContent] = useState(post?.content_markdown || "");
  const [excerpt, setExcerpt] = useState(post?.excerpt || "");
  const [status, setStatus] = useState<PostStatus>(post?.status ?? "draft");
  const [scheduledAt, setScheduledAt] = useState(
    post?.status === "scheduled" ? scheduleInstant(post.published_at) : "",
  );
  const [editorRevision, setEditorRevision] = useState(0);
  const submitting = useRef(false);
  const [coverImageUrl, setCoverImageUrl] = useState(
    post?.cover_image_url || "",
  );
  const [seoTitle, setSeoTitle] = useState(post?.seo_title || "");
  const [seoDescription, setSeoDescription] = useState(
    post?.seo_description || "",
  );
  const [canonicalUrl, setCanonicalUrl] = useState(post?.canonical_url || "");
  const [noindex, setNoindex] = useState(post?.noindex || false);
  const [selectedTags, setSelectedTags] = useState<string[]>(
    post?.tags.map((tag) => tag.id) || [],
  );

  const [rejectedTags, setRejectedTags] = useState<string[]>([]);
  const unavailableTags = selectedTags.filter(
    (id) => rejectedTags.includes(id) || !allTags.some((tag) => tag.id === id),
  );
  const values: PostDraftValues = {
    title,
    content,
    excerpt,
    coverImageUrl,
    selectedTags,
    status,
    ...(status === "scheduled" ? { scheduledAt } : {}),
    seoTitle,
    seoDescription,
    canonicalUrl,
    noindex,
  };
  const [initialValues] = useState(values);
  const draft = useLocalDraft({
    postId: post?.id ?? null,
    serverVersion: post?.content_version ?? null,
    initialValues,
    values,
    onRestore: (restored) => {
      setTitle(restored.title);
      setContent(restored.content);
      setExcerpt(restored.excerpt);
      setCoverImageUrl(restored.coverImageUrl);
      setSelectedTags(restored.selectedTags);
      setStatus(restored.status);
      setScheduledAt(restored.scheduledAt ?? "");
      setSeoTitle(restored.seoTitle);
      setSeoDescription(restored.seoDescription);
      setCanonicalUrl(restored.canonicalUrl);
      setNoindex(restored.noindex);
      setEditorRevision((revision) => revision + 1);
    },
  });
  const editorKey = `${post?.id ?? "new"}-${editorRevision}`;
  const showAutoSaveHint = draft.dirty;

  const toggleTag = (tagId: string) => {
    setSelectedTags((prev) =>
      prev.includes(tagId)
        ? prev.filter((id) => id !== tagId)
        : [...prev, tagId],
    );
  };

  const insertMediaFile = (file: StoredFile) => {
    const alt =
      file.name
        .replace(/\.[^.]+$/, "")
        .replace(/[\[\]\r\n]/g, " ")
        .trim() || "image";
    const markdown = `\n![${alt}](${file.url})\n`;
    const editor = editorRef.current;

    if (!editor) {
      setContent((current) => `${current}${markdown}`);
      setMediaPickerOpen(false);
      return;
    }

    editor.focus(() => {
      editor.insertMarkdown(markdown);
      window.setTimeout(() => setContent(editor.getMarkdown()), 0);
    });
    setMediaPickerOpen(false);
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting.current || !draft.ready || draft.recovery) return;
    const pending = draft.beginSubmission();
    if (!pending) {
      toast.error("请先核对最新服务器版本；当前输入已保留。");
      return;
    }
    submitting.current = true;
    const submitted = pending.submittedValues;
    const formData = new FormData();
    formData.append("request_id", pending.requestId);
    if (pending.expectedVersion)
      formData.append("expected_version", pending.expectedVersion);
    formData.append("title", submitted.title);
    formData.append("content_markdown", submitted.content);
    formData.append("excerpt", submitted.excerpt);
    if (pending.submitStatus) {
      formData.append("status", submitted.status);
      if (submitted.status === "scheduled")
        formData.append("published_at", submitted.scheduledAt ?? "");
      else if (pending.clearSchedule) formData.append("published_at", "");
    }
    formData.append("cover_image_url", submitted.coverImageUrl);
    formData.append("seo_title", submitted.seoTitle);
    formData.append("seo_description", submitted.seoDescription);
    formData.append("canonical_url", submitted.canonicalUrl);
    formData.append("noindex", String(submitted.noindex));
    submitted.selectedTags.forEach((tagId) => formData.append("tags", tagId));

    startTransition(async () => {
      try {
        const result = pending.postId
          ? await updatePost(pending.postId, formData)
          : await createPost(formData);

        if (!result.success) {
          draft.submissionFailed(
            "code" in result && typeof result.code === "string"
              ? result.code
              : undefined,
          );
          if (result.invalidTagIds) setRejectedTags(result.invalidTagIds);
          setReviewPost(null);
          setReviewAcknowledged(false);
          toast.error(result.error || "保存失败");
          return;
        }

        const savedPostId = result.postId;
        if (!savedPostId || !result.contentVersion)
          throw new Error("保存回执不完整，请重试确认；当前输入已保留。");
        if (result.replayed) {
          // A receipt proves the original write, not that the article still
          // exists or still has that content. Never clear the last local copy.
          const latest = await readPostForConflict(savedPostId);
          if (!latest.success) {
            if (latest.code === "POST_NOT_FOUND")
              draft.submissionFailed(latest.code);
            toast.error(latest.error);
            return;
          }
          if (latest.post.content_version !== result.contentVersion) {
            draft.submissionFailed("POST_CONFLICT");
            setReviewAcknowledged(false);
            setReviewPost(latest.post);
            toast.error("上次提交成功后文章又有变动，已保留本机副本。");
            return;
          }
        }
        if (draft.markSaved(submitted, savedPostId, result.contentVersion)) {
          if (!pending.postId) {
            // A reload now opens the created article. If Next remounts this
            // route, the draft hook hands this document's continuation over.
            window.history.replaceState(
              null,
              "",
              `/admin/posts/${savedPostId}`,
            );
          }
          toast.info(
            "已保存提交时的内容，后续修改仍保留在编辑器中，请再次保存。",
          );
        } else {
          router.push("/admin");
          router.refresh();
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "保存失败");
      } finally {
        submitting.current = false;
      }
    });
  };

  const handleDelete = () => {
    const { postId, version } = draft;
    if (!postId || !version || draft.pendingSubmission || draft.conflictCode) {
      toast.error("请先确认上次保存结果并核对文章版本。");
      return;
    }
    startTransition(async () => {
      try {
        const result = await deletePost(postId, version);
        if (!result.success) {
          if (
            result.code === "POST_NOT_FOUND" ||
            result.code === "POST_CONFLICT"
          ) {
            draft.submissionFailed(result.code);
            setShowDelete(false);
            setReviewPost(null);
            setReviewAcknowledged(false);
          }
          toast.error(result.error || "删除失败");
          return;
        }
        draft.clearDraft();
        toast.success("\u6587\u7ae0\u5df2\u5220\u9664");
        router.push("/admin");
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "删除失败");
      }
    });
  };

  const saveLocalCopy = () => {
    draft.flushDraft();
    const url = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify(
            { values, pendingSubmission: draft.pendingSubmission },
            null,
            2,
          ),
        ],
        { type: "application/json" },
      ),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `quietpress-draft-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const readLatestVersion = async () => {
    if (!draft.postId) return;
    setReviewLoading(true);
    setReviewAcknowledged(false);
    setReviewPost(null);
    try {
      const result = await readPostForConflict(draft.postId);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      if (!result.post.content_version)
        throw new Error("未取得文章版本，请刷新后重试。");
      setReviewPost(result.post);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "读取服务器版本失败",
      );
    } finally {
      setReviewLoading(false);
    }
  };

  return (
    <div className="relative">
      {draft.recovery && (
        <section
          className="admin-panel mb-5 space-y-3 p-4"
          aria-label="恢复未保存草稿"
        >
          <p role="status" className="text-sm text-foreground">
            {draft.versionConflict
              ? "服务器文章已更新。本机草稿来自旧版本，请选择要继续编辑的内容。"
              : "发现本机未保存的草稿，请选择是否恢复。"}
          </p>
          {draft.recoveries.length > 1 && (
            <div className="space-y-2">
              <Label htmlFor="local-draft-choice">选择要恢复的草稿</Label>
              <select
                id="local-draft-choice"
                value={draft.selectedRecoveryKey}
                onChange={(event) => draft.selectRecovery(event.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                {draft.recoveries.map((entry) => (
                  <option key={entry.key} value={entry.key}>
                    {entry.draft.values.title || "未命名草稿"} ·{" "}
                    {entry.draft.savedAt || "旧版草稿"}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={draft.restoreRecovery}>
              恢复本地草稿
            </Button>
            {!post && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={draft.dismissRecovery}
              >
                另写一篇，保留这些草稿
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={draft.discardRecovery}
            >
              {post ? "使用服务器版本" : "放弃本地草稿"}
            </Button>
          </div>
        </section>
      )}
      {!draft.recovery && draft.otherSessionChanged && (
        <p role="status" className="mb-4 text-sm text-muted-foreground">
          另一标签页的草稿已变化。本页保留独立副本，重新打开编辑器可选择其他副本。
        </p>
      )}
      {!draft.recovery && !isPending && draft.pendingSubmission && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm text-muted-foreground">
            上次保存尚未确认。再次保存将重试相同内容，当前续写会继续保留。
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={saveLocalCopy}
          >
            保存当前内容副本
          </Button>
        </div>
      )}
      {!draft.recovery && draft.conflictCode && (
        <section
          className="admin-panel mb-5 space-y-3 p-4"
          aria-label="核对文章冲突"
        >
          <p role="alert" className="text-sm text-destructive">
            {draft.conflictCode === "POST_NOT_FOUND"
              ? "服务器文章已不存在，当前输入已保留。"
              : "服务器内容或提交状态已变化，当前输入已保留。请先核对最新服务器版本。"}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                draft.startAsNewDraft();
                setShowDelete(false);
                setReviewPost(null);
                setReviewAcknowledged(false);
                window.history.replaceState(null, "", "/admin/posts/new");
              }}
            >
              转为独立新草稿
            </Button>
            {draft.postId && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={reviewLoading}
                onClick={readLatestVersion}
              >
                {reviewLoading ? "读取中..." : "读取最新服务器版本"}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={saveLocalCopy}
            >
              保存当前内容副本
            </Button>
          </div>
          {reviewPost && draft.postId && (
            <div className="space-y-3 border-t border-border pt-3">
              <p className="text-sm font-medium">
                服务器当前标题：{reviewPost.title}
              </p>
              <pre
                aria-label="服务器当前正文"
                className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md border border-border p-3 text-xs"
              >
                {reviewPost.content_markdown}
              </pre>
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">
                  查看服务器的摘要、标签与发布设置
                </summary>
                <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 break-words">
                  <dt>摘要</dt>
                  <dd>{reviewPost.excerpt || "未设置"}</dd>
                  <dt>标签</dt>
                  <dd>
                    {reviewPost.tags.map((tag) => tag.name).join("、") ||
                      "未设置"}
                  </dd>
                  <dt>状态</dt>
                  <dd>
                    {
                      {
                        draft: "草稿",
                        scheduled: "已计划",
                        published: "已发布",
                        archived: "已归档",
                      }[reviewPost.status]
                    }
                  </dd>
                  {reviewPost.status === "scheduled" && (
                    <>
                      <dt>计划时间</dt>
                      <dd>
                        {scheduleInstant(reviewPost.published_at) || "未设置"}
                      </dd>
                    </>
                  )}
                  <dt>封面</dt>
                  <dd>{reviewPost.cover_image_url || "未设置"}</dd>
                  <dt>SEO 标题</dt>
                  <dd>{reviewPost.seo_title || "未设置"}</dd>
                  <dt>SEO 描述</dt>
                  <dd>{reviewPost.seo_description || "未设置"}</dd>
                  <dt>Canonical URL</dt>
                  <dd>{reviewPost.canonical_url || "未设置"}</dd>
                  <dt>禁止索引</dt>
                  <dd>{reviewPost.noindex ? "是" : "否"}</dd>
                </dl>
              </details>
              <p className="text-xs text-muted-foreground">
                核对后可在下方编辑器合并内容。继续保存会以当前输入更新这个服务器版本；若服务器再次变化，仍会阻止覆盖。
              </p>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={reviewAcknowledged}
                  onChange={(event) =>
                    setReviewAcknowledged(event.target.checked)
                  }
                />
                我已核对服务器版本，保留当前输入继续编辑
              </label>
              <Button
                type="button"
                size="sm"
                disabled={!reviewAcknowledged}
                onClick={() => {
                  if (!reviewAcknowledged || !reviewPost.content_version)
                    return;
                  draft.useReviewedServerVersion(
                    reviewPost.content_version,
                    postDraftValues(reviewPost),
                  );
                  setReviewPost(null);
                  setReviewAcknowledged(false);
                }}
              >
                以此版本为基准继续编辑
              </Button>
            </div>
          )}
        </section>
      )}
      {draft.storageFailed && (
        <p role="alert" className="mb-4 text-sm text-destructive">
          本机草稿保存失败，请及时保存文章，避免丢失修改。
        </p>
      )}
      <form onSubmit={handleSubmit} className="post-editor-form">
        <fieldset
          disabled={!draft.ready || Boolean(draft.recovery)}
          className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]"
        >
          <main className="post-editor-main min-w-0 space-y-6 xl:space-y-0">
            <section className="post-editor-title-section space-y-4 xl:space-y-3">
              <div className="space-y-2">
                <Label htmlFor="title">标题</Label>
                <Input
                  id="title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="文章标题"
                  required
                  className="h-10 text-base font-medium"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="excerpt">摘要</Label>
                <Textarea
                  id="excerpt"
                  value={excerpt}
                  onChange={(event) => setExcerpt(event.target.value)}
                  placeholder="文章摘要，可选"
                  rows={2}
                  className="min-h-14 resize-none"
                />
              </div>
            </section>

            <section className="post-editor-content-section min-w-0 space-y-2">
              <div className="flex flex-col gap-3 border-b border-border pb-3 sm:flex-row sm:items-center sm:justify-between xl:pb-2">
                <div className="flex flex-wrap items-center gap-3">
                  <Label className="text-sm font-medium">内容</Label>
                  <span className="text-[11px] font-sans text-muted-foreground/70 select-none">
                    {content.length} 字符 · 预计{" "}
                    {Math.max(1, Math.ceil(content.length / 400))} 分钟阅读
                  </span>
                  <span
                    className={`hidden min-w-40 items-center gap-1.5 text-[11px] text-muted-foreground/60 transition-opacity md:inline-flex ${showAutoSaveHint ? "opacity-100" : "opacity-0"}`}
                    aria-hidden={!showAutoSaveHint}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500/70" />
                    {draft.savedLocally ? "本机草稿自动保存" : "有未保存的修改"}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <MediaPickerDialog
                    open={mediaPickerOpen}
                    onOpenChange={setMediaPickerOpen}
                    onSelect={insertMediaFile}
                  />
                  <Button
                    type="button"
                    variant={showCheatsheet ? "secondary" : "outline"}
                    size="sm"
                    onClick={() => setShowCheatsheet((value) => !value)}
                    className="h-8 gap-1.5 text-xs"
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    {showCheatsheet ? "关闭指南" : "排版指南"}
                  </Button>
                </div>
              </div>

              <RichMarkdownEditor
                ref={editorRef}
                key={editorKey}
                markdown={content}
                onChange={(markdown) => setContent(markdown)}
                imageUploadConfig={uploadConfig}
                placeholder="开始写作，或直接粘贴图片..."
                spellCheck
                readOnly={!draft.ready || Boolean(draft.recovery)}
              />

              {showCheatsheet && (
                <div className="admin-panel p-4 text-sm text-muted-foreground">
                  <div className="mb-3 flex items-center gap-2 text-sm font-medium text-foreground">
                    <BookOpen className="h-4 w-4 text-muted-foreground" />
                    排版指南
                  </div>
                  <div className="grid gap-2 text-xs leading-relaxed sm:grid-cols-2">
                    <p>
                      工具栏可插入标题、列表、链接、图片、表格、分割线和代码块。
                    </p>
                    <p>
                      支持 Markdown 快捷语法，例如 ## 标题、- 列表、``` 代码块。
                    </p>
                    <p>粘贴或拖拽图片会自动压缩上传，并插入当前光标位置。</p>
                    <p>需要精修 Markdown 时，可切换到源码模式编辑。</p>
                  </div>
                </div>
              )}

              <p className="text-xs text-muted-foreground xl:hidden">
                粘贴或拖拽图片会自动压缩上传。
              </p>
            </section>
          </main>

          <aside className="post-editor-sidebar space-y-3 xl:sticky xl:top-20 xl:self-start">
            <PublishPanel
              status={status}
              isPending={isPending}
              savedStatus={draft.postId ? draft.savedValues.status : undefined}
              scheduledAt={scheduledAt}
              cronConfigured={cronConfigured}
              ready={draft.ready}
              retrying={Boolean(draft.pendingSubmission)}
              onScheduleChange={setScheduledAt}
              showDelete={showDelete}
              onStatusChange={setStatus}
              onCancel={() => {
                if (draft.confirmLeave()) router.push("/admin");
              }}
              onDelete={handleDelete}
              onShowDeleteChange={setShowDelete}
            />

            <CoverPanel
              siteUrl={siteUrl}
              coverImageUrl={coverImageUrl}
              uploadConfig={uploadConfig}
              onCoverImageUrlChange={setCoverImageUrl}
            />

            {unavailableTags.length > 0 && (
              <section
                className="admin-panel space-y-2 p-4 text-sm"
                role="alert"
              >
                <p>
                  有 {unavailableTags.length}{" "}
                  个所选标签已不可用，请移除后重新保存。
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setSelectedTags(
                      selectedTags.filter(
                        (id) => !unavailableTags.includes(id),
                      ),
                    )
                  }
                >
                  移除失效标签
                </Button>
              </section>
            )}
            <TagsPanel
              allTags={allTags}
              selectedTags={selectedTags}
              onToggleTag={toggleTag}
            />

            <SeoPanel
              showSeo={showSeo}
              seoTitle={seoTitle}
              seoDescription={seoDescription}
              canonicalUrl={canonicalUrl}
              noindex={noindex}
              onShowSeoChange={setShowSeo}
              onSeoTitleChange={setSeoTitle}
              onSeoDescriptionChange={setSeoDescription}
              onCanonicalUrlChange={setCanonicalUrl}
              onNoindexChange={setNoindex}
            />

            {children}
          </aside>
        </fieldset>
      </form>
    </div>
  );
}
