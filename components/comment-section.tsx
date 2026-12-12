"use client";

import { commentText } from "@/lib/comment-text";
import { useEffect, useRef, useState } from "react";
import { formatDate } from "@/lib/blog-utils";
import { readApiJson } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { MessageSquare, Reply, ChevronDown, ChevronUp } from "lucide-react";

interface Comment {
  id: string;
  post_id: string;
  parent_id: string | null;
  author_name: string;
  content: string;
  created_at: string;
  children: Comment[];
}

interface CommentSectionProps {
  postId: string;
  readOnly: boolean;
}

type ComposerState = "closed" | "editing" | "submitted";

function useCommentComposer() {
  const [state, setState] = useState<ComposerState>("closed");
  const triggerRef = useRef<HTMLButtonElement>(null);

  function close(next: "closed" | "submitted", returnFocus: boolean) {
    setState(next);
    if (returnFocus) {
      requestAnimationFrame(() =>
        triggerRef.current?.focus({ preventScroll: true }),
      );
    }
  }

  return {
    state,
    triggerRef,
    open: () => setState("editing"),
    cancel: () => close("closed", true),
    submitted: (returnFocus: boolean) => close("submitted", returnFocus),
  };
}

function CommentReceipt({
  state,
  reply = false,
}: {
  state: ComposerState;
  reply?: boolean;
}) {
  if (state === "closed") return null;
  return (
    <p
      role="status"
      className="my-3 text-sm text-emerald-600 empty:m-0 dark:text-emerald-400"
    >
      {state === "submitted" &&
        (reply
          ? "回复已提交，等待审核后显示。"
          : "评论已提交，等待审核后显示。")}
    </p>
  );
}

export function CommentSection({ postId, readOnly }: CommentSectionProps) {
  const [comments, setComments] = useState<Comment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { state, triggerRef, open, cancel, submitted } = useCommentComposer();

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/comments?postId=${postId}`)
      .then((res) =>
        readApiJson<{ comments: Comment[]; message?: string }>(res),
      )
      .then((data) => {
        if (cancelled) return;
        if (data.message) setError(data.message);
        else setComments(data.comments || []);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [postId]);

  return (
    <section className="mt-16 pt-10 border-t border-border/40">
      <div className="flex items-center justify-between mb-8">
        <h2 className="font-serif text-lg font-semibold text-foreground flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-muted-foreground" />
          评论
          {!loading && comments.length > 0 && (
            <span className="text-sm font-normal text-muted-foreground">
              ({comments.length})
            </span>
          )}
        </h2>
        {!readOnly && state !== "editing" && (
          <Button ref={triggerRef} variant="outline" size="sm" onClick={open}>
            写评论
          </Button>
        )}
      </div>

      {!readOnly && state === "editing" && (
        <CommentForm
          postId={postId}
          onSubmitted={submitted}
          onCancel={cancel}
        />
      )}

      {!readOnly && <CommentReceipt state={state} />}

      {error ? (
        <p className="text-sm text-muted-foreground">{error}</p>
      ) : loading ? (
        <div className="space-y-4">
          {[1, 2].map((i) => (
            <div key={i} className="animate-pulse space-y-2">
              <div className="h-4 bg-muted rounded w-24" />
              <div className="h-3 bg-muted/50 rounded w-full" />
              <div className="h-3 bg-muted/50 rounded w-3/4" />
            </div>
          ))}
        </div>
      ) : comments.length === 0 ? (
        <p className="text-sm text-muted-foreground py-8 text-center">
          暂无公开评论。
        </p>
      ) : (
        <div className="space-y-6">
          {comments.map((comment) => (
            <CommentItem
              key={comment.id}
              comment={comment}
              postId={postId}
              readOnly={readOnly}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function CommentItem({
  comment,
  postId,
  readOnly,
  depth = 0,
}: {
  comment: Comment;
  postId: string;
  readOnly: boolean;
  depth?: number;
}) {
  const { state, triggerRef, open, cancel, submitted } = useCommentComposer();
  const [collapsed, setCollapsed] = useState(false);

  return (
    <div className={depth > 0 ? "ml-6 pl-4 border-l-2 border-border/30" : ""}>
      <div className="space-y-1.5">
        <div className="flex items-center gap-2 text-[12px]">
          <span className="font-semibold text-foreground">
            {comment.author_name}
          </span>
          <span className="text-muted-foreground">
            {formatDate(comment.created_at)}
          </span>
        </div>
        <p className="whitespace-pre-wrap wrap-anywhere text-[14px] text-muted-foreground leading-relaxed">
          {commentText(comment.content)}
        </p>
        <div className="flex items-center gap-3">
          {!readOnly && state !== "editing" && (
            <button
              ref={triggerRef}
              type="button"
              onClick={open}
              className="text-[11px] text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1"
            >
              <Reply className="h-3 w-3" />
              回复
            </button>
          )}
          {comment.children.length > 0 && (
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              aria-expanded={!collapsed}
              className="text-[11px] text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1"
            >
              {collapsed ? (
                <ChevronDown className="h-3 w-3" />
              ) : (
                <ChevronUp className="h-3 w-3" />
              )}
              {comment.children.length} 条回复
            </button>
          )}
        </div>
      </div>

      {!readOnly && state === "editing" && (
        <div className="mt-3">
          <CommentForm
            postId={postId}
            parentId={comment.id}
            onSubmitted={submitted}
            onCancel={cancel}
          />
        </div>
      )}

      {!readOnly && <CommentReceipt state={state} reply />}

      {comment.children.length > 0 && (
        <div hidden={collapsed}>
          {comment.children.map((child) => (
            <div key={child.id} className="mt-3">
              <CommentItem
                comment={child}
                postId={postId}
                readOnly={readOnly}
                depth={depth + 1}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function CommentForm({
  postId,
  parentId,
  onSubmitted,
  onCancel,
}: {
  postId: string;
  parentId?: string;
  onSubmitted: (returnFocus: boolean) => void;
  onCancel: () => void;
}) {
  const [isPending, setIsPending] = useState(false);
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isPending || !content.trim()) return;

    const form = e.currentTarget;
    setIsPending(true);
    setError(null);
    try {
      const res = await fetch("/api/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          postId,
          parentId: parentId || null,
          authorName: name.trim() || "Anonymous",
          content: content.trim(),
        }),
      });
      const receipt = await readApiJson<{ accepted: boolean } | null>(res);
      if (receipt?.accepted !== true)
        throw new Error("未收到提交确认，请稍后再试。");
      onSubmitted(
        form.contains(document.activeElement) ||
          document.activeElement === document.body,
      );
    } catch (error) {
      setError(error instanceof Error ? error.message : "提交失败，请稍后重试");
    } finally {
      setIsPending(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 bg-muted/30 border border-border/40 rounded-lg p-4 animate-fade-in"
    >
      <Input
        readOnly={isPending}
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="你的名字（选填）"
        aria-label="你的名字"
        className="h-9 text-sm"
        maxLength={50}
      />
      <Textarea
        autoFocus
        readOnly={isPending}
        value={content}
        onChange={(e) => setContent(e.target.value)}
        placeholder="写下你的评论..."
        aria-label="评论内容"
        rows={3}
        className="text-sm"
        maxLength={5000}
        required
      />
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={isPending || !content.trim()}>
          {isPending ? "提交中..." : parentId ? "回复" : "发表评论"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={isPending}
          onClick={onCancel}
        >
          取消
        </Button>
      </div>
    </form>
  );
}
