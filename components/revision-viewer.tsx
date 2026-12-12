"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, Clock, Loader2 } from "lucide-react";
import { formatDateTime } from "@/lib/date-format";
import { readApiJson } from "@/lib/api-client";
import { compareRevisionText } from "@/lib/revision-preview";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from "@/components/ui/dialog";

interface RevisionSummary {
  id: string;
  title: string;
  created_at: string;
}
interface RevisionText {
  title: string;
  excerpt: string | null;
  content_markdown: string;
}
interface RevisionViewerProps {
  postId: string;
  currentContent: string;
  currentTitle: string;
  currentExcerpt: string | null;
}

function timestamp(value: string) {
  return formatDateTime(value, { dateStyle: "short", timeStyle: "medium" });
}

function useRevisionData<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { signal: controller.signal })
      .then(readApiJson<T>)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setError(err.message || "无法读取修订，请重试。");
      });
    return () => controller.abort();
  }, [url]);
  return { data, error };
}

function Loading({ error }: { error: string }) {
  return error ? (
    <p role="alert" className="p-3 text-sm text-destructive">
      {error}
    </p>
  ) : (
    <p role="status" className="flex gap-2 p-3 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" />
      正在读取修订…
    </p>
  );
}

function Comparison({
  previous,
  current,
}: {
  previous: RevisionText;
  current: RevisionText;
}) {
  const body = compareRevisionText(
    previous.content_markdown,
    current.content_markdown,
  );
  const changes = [
    previous.title !== current.title ? "标题" : null,
    (previous.excerpt ?? "") !== (current.excerpt ?? "") ? "摘要" : null,
    body.changed ? "正文" : null,
  ].filter(Boolean);
  return (
    <>
      <p className="text-sm">
        {changes.length
          ? `变动字段：${changes.join("、")}`
          : "标题、摘要与正文一致。"}
        {body.changed && ` 正文首处差异在第 ${body.line} 行。`}
        {body.truncated && " 长文仅展示节选，创建草稿会复制全文。"}
      </p>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        {[
          { label: "所选修订", text: previous, content: body.previous },
          {
            label: "编辑器已载入的保存版本",
            text: current,
            content: body.current,
          },
        ].map(({ label, text, content }) => (
          <section
            key={label}
            aria-label={label}
            className="min-w-0 space-y-2 rounded-md border p-3 [overflow-wrap:anywhere]"
          >
            <h3 className="text-xs font-medium text-muted-foreground">
              {label}
            </h3>
            <p className="text-sm font-semibold" dir="auto">
              {text.title}
            </p>
            <p className="text-xs text-muted-foreground" dir="auto">
              {text.excerpt || "无摘要"}
            </p>
            <pre
              className="max-h-60 overflow-auto whitespace-pre-wrap border-t pt-2 text-xs leading-relaxed"
              dir="auto"
            >
              {content}
            </pre>
          </section>
        ))}
      </div>
    </>
  );
}

function RevisionDetail({
  postId,
  revisionId,
  current,
}: {
  postId: string;
  revisionId: string;
  current: RevisionText;
}) {
  const { data, error } = useRevisionData<{ revision: RevisionText }>(
    `/api/admin/revisions?postId=${postId}&revisionId=${revisionId}`,
  );
  const [draftId, setDraftId] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const busy = useRef(false);
  const request = useRef<string | null>(null);

  const copy = async () => {
    if (busy.current || draftId) return;
    busy.current = true;
    setPending(true);
    setFailure("");
    const key = `quietpress:revision-copy:${postId}:${revisionId}`;
    let persisted = false;
    try {
      // Persist before sending so an unknown response can be retried after reload.
      // Keep the in-dialog identity if storage is blocked or full.
      try {
        request.current ??= sessionStorage.getItem(key) ?? crypto.randomUUID();
        sessionStorage.setItem(key, request.current);
        persisted = true;
      } catch {
        request.current ??= crypto.randomUUID();
      }
      const requestId = request.current;
      const response = await fetch("/api/admin/revisions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ postId, revisionId, requestId }),
      });
      const result = await readApiJson<{ postId: string }>(response);
      if (!result.postId) throw new Error("回执不完整，请重试核对。");
      setDraftId(result.postId);
      try {
        if (persisted) sessionStorage.removeItem(key);
      } catch {
        // The server receipt has already confirmed creation.
      }
    } catch (err) {
      const message =
        err instanceof Error && !(err instanceof TypeError)
          ? err.message
          : "创建结果尚未确认，请重试核对。";
      setFailure(
        persisted
          ? message
          : message + " 浏览器存储不可用，请留在当前对话框重试。",
      );
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  if (!data) return <Loading error={error} />;
  return (
    <>
      <Comparison previous={data.revision} current={current} />
      {failure && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
      {draftId ? (
        <p role="status" className="text-sm">
          已创建独立草稿。{" "}
          <a
            className="underline"
            href={`/admin/posts/${draftId}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            在新标签页打开草稿
          </a>
        </p>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
            只复制所选修订的标题、摘要与正文。原文和当前输入保持不变，新草稿不会发布。
          </p>
          <Button type="button" disabled={pending} onClick={copy}>
            {pending ? "正在创建…" : failure ? "重试创建草稿" : "恢复为新草稿"}
          </Button>
        </div>
      )}
    </>
  );
}

function RevisionList({
  postId,
  currentTitle,
  currentContent,
  currentExcerpt,
}: RevisionViewerProps) {
  const { data, error } = useRevisionData<{
    revisions: RevisionSummary[];
    message?: string;
  }>(`/api/admin/revisions?postId=${postId}&view=list`);
  if (!data || data.message)
    return <Loading error={error || data?.message || ""} />;
  if (!data.revisions.length)
    return <p className="p-4 text-sm text-muted-foreground">暂无修订记录。</p>;
  return (
    <div className="max-h-80 divide-y overflow-auto border-t">
      {data.revisions.map((rev) => (
        <Dialog key={rev.id}>
          <DialogTrigger asChild>
            <button
              type="button"
              className="flex w-full flex-col gap-1 px-4 py-2.5 text-left hover:bg-muted/30"
            >
              <span className="w-full truncate text-sm">{rev.title}</span>
              <span className="text-xs text-muted-foreground">
                {timestamp(rev.created_at)} · 核对差异
              </span>
            </button>
          </DialogTrigger>
          <DialogContent className="max-h-[90dvh] min-w-0 overflow-auto sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle>核对修订</DialogTitle>
              <DialogDescription>
                {timestamp(rev.created_at)}{" "}
                的修订与已载入版本对照，不含正在编辑的未保存内容。
              </DialogDescription>
            </DialogHeader>
            <RevisionDetail
              postId={postId}
              revisionId={rev.id}
              current={{
                title: currentTitle,
                content_markdown: currentContent,
                excerpt: currentExcerpt,
              }}
            />
          </DialogContent>
        </Dialog>
      ))}
    </div>
  );
}

export function RevisionViewer(props: RevisionViewerProps) {
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="admin-panel overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/30"
        aria-expanded={expanded}
      >
        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
          <Clock className="h-4 w-4 text-muted-foreground" />
          修订历史
        </span>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          {expanded ? "收起" : "查看"}
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform ${expanded ? "rotate-180" : ""}`}
          />
        </span>
      </button>
      {expanded && <RevisionList key={props.postId} {...props} />}
    </section>
  );
}
