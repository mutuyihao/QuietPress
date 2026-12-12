"use client";

import { commentText } from "@/lib/comment-text";
import { useEffect, useReducer, useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "@/components/ui/lazy-toast";
import { formatDate } from "@/lib/blog-utils";
import { postPath } from "@/lib/route-segments";
import { readApiJson } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import {
  Check,
  Trash2,
  ExternalLink,
  Loader2,
  MessageSquare,
} from "lucide-react";

interface CommentWithPost {
  id: string;
  post_id: string;
  author_name: string;
  content: string;
  status: string;
  created_at: string;
  posts: { title: string; slug: string };
}

type CommentStatus = "pending" | "approved" | "spam";

interface CommentList {
  status: CommentStatus;
  page: number;
  pageSize: number;
  total: number;
  comments: CommentWithPost[];
  error?: string;
}

export default function AdminCommentsPage() {
  const [activeTab, setActiveTab] = useState<CommentStatus>("pending");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<CommentList | null>(null);
  const [revision, refresh] = useReducer((value: number) => value + 1, 0);
  const [isPending, startTransition] = useTransition();
  const list =
    result?.status === activeTab && result.page === page ? result : null;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    fetch(`/api/admin/comments?status=${activeTab}&page=${page}&pageSize=25`, {
      signal,
    })
      .then((res) =>
        readApiJson<{
          comments: CommentWithPost[];
          page: number;
          pageSize: number;
          total: number;
          message?: string;
        }>(res),
      )
      .then((data) => {
        if (!signal.aborted) {
          const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize));
          if (page > lastPage && !data.message) {
            setPage(lastPage);
            return;
          }
          setResult({
            status: activeTab,
            page,
            pageSize: data.pageSize,
            total: data.total,
            comments: data.comments || [],
            error: data.message,
          });
        }
      })
      .catch((err) => {
        if (!signal.aborted) {
          setResult({
            status: activeTab,
            page,
            pageSize: 25,
            total: 0,
            comments: [],
            error: err instanceof Error ? err.message : "读取评论失败",
          });
        }
      });

    return () => controller.abort();
  }, [activeTab, page, revision]);

  const handleAction = (id: string, action: "approved" | "spam" | "delete") => {
    startTransition(async () => {
      try {
        if (action === "delete") {
          await readApiJson<{ deleted: boolean }>(
            await fetch(`/api/admin/comments?id=${id}`, { method: "DELETE" }),
          );
        } else {
          await readApiJson<{ updated: boolean }>(
            await fetch("/api/admin/comments", {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ id, status: action }),
            }),
          );
        }
        setResult((current) =>
          current?.status === activeTab && current.page === page
            ? {
                ...current,
                comments: current.comments.filter((c) => c.id !== id),
                total: Math.max(0, current.total - 1),
              }
            : current,
        );
        refresh();
      } catch (err: unknown) {
        toast.error(err instanceof Error ? err.message : "操作失败");
      }
    });
  };

  return (
    <div className="admin-page">
      <div className="admin-page-header">
        <h1 className="admin-page-title">评论管理</h1>
        <p className="admin-page-description">审核和管理文章评论。</p>
      </div>

      <div className="admin-tabs" role="tablist" aria-label="评论状态筛选">
        {[
          { value: "pending" as const, label: "待审核" },
          { value: "approved" as const, label: "已通过" },
          { value: "spam" as const, label: "垃圾" },
        ].map((tab) => (
          <button
            type="button"
            key={tab.value}
            role="tab"
            onClick={() => {
              if (activeTab !== tab.value) {
                setResult(null);
                setPage(1);
                setActiveTab(tab.value);
              }
            }}
            aria-selected={activeTab === tab.value}
            disabled={isPending}
            className={`admin-tab ${
              activeTab === tab.value ? "admin-tab-active" : ""
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {list && !list.error && (
        <p className="text-sm text-muted-foreground" role="status">
          共 {list.total} 条评论，每页 {list.pageSize} 条
        </p>
      )}

      {!list ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground py-8">
          <Loader2 className="h-4 w-4 animate-spin" />
          加载中...
        </div>
      ) : list.error ? (
        <div className="admin-empty space-y-3 py-12">
          <p role="alert" className="text-sm text-muted-foreground">
            {list.error}
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setResult(null);
              refresh();
            }}
          >
            重试
          </Button>
        </div>
      ) : list.comments.length === 0 ? (
        <div className="admin-empty py-16">
          <MessageSquare className="h-10 w-10 text-muted-foreground/30 mb-3" />
          <p className="text-sm text-muted-foreground">
            暂无
            {activeTab === "pending"
              ? "待审核"
              : activeTab === "approved"
                ? "已通过"
                : "垃圾"}
            评论
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {list.comments.map((comment) => (
            <div
              key={comment.id}
              className="admin-panel grid gap-3 p-5 sm:grid-cols-[minmax(0,1fr)_auto]"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px]">
                  <span className="wrap-anywhere font-semibold text-foreground">
                    {comment.author_name}
                  </span>
                  <time
                    dateTime={comment.created_at}
                    className="text-muted-foreground/50"
                  >
                    {formatDate(comment.created_at)}
                  </time>
                </div>
                <Link
                  href={postPath(comment.posts.slug)}
                  className="inline-flex max-w-full items-baseline gap-1 text-[12px] text-muted-foreground/60 transition-colors hover:text-primary"
                >
                  <ExternalLink className="h-3 w-3 shrink-0" />
                  <span className="wrap-anywhere">{comment.posts.title}</span>
                </Link>
              </div>
              <p className="whitespace-pre-wrap wrap-anywhere text-[14px] text-muted-foreground leading-relaxed sm:col-span-2">
                {commentText(comment.content)}
              </p>
              <div className="flex flex-wrap items-center gap-2 sm:col-start-2 sm:row-start-1 sm:self-start">
                {activeTab !== "approved" && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-emerald-600 border-emerald-500/30 hover:bg-emerald-500/10"
                    onClick={() => handleAction(comment.id, "approved")}
                    disabled={isPending}
                  >
                    <Check className="h-3.5 w-3.5 mr-1" />
                    通过
                  </Button>
                )}
                {activeTab !== "spam" && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-amber-600 border-amber-500/30 hover:bg-amber-500/10"
                    onClick={() => handleAction(comment.id, "spam")}
                    disabled={isPending}
                  >
                    标为垃圾
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive hover:text-destructive"
                  onClick={() => handleAction(comment.id, "delete")}
                  disabled={isPending}
                  aria-label={`删除${comment.author_name}的评论`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
      {list && !list.error && list.total > list.pageSize && (
        <nav
          className="flex items-center justify-between gap-3"
          aria-label="评论分页"
        >
          <Button
            variant="outline"
            size="sm"
            disabled={page === 1 || isPending}
            onClick={() => setPage((current) => current - 1)}
          >
            上一页
          </Button>
          <span className="text-sm text-muted-foreground">
            第 {page} / {Math.max(1, Math.ceil(list.total / list.pageSize))} 页
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page * list.pageSize >= list.total || isPending}
            onClick={() => setPage((current) => current + 1)}
          >
            下一页
          </Button>
        </nav>
      )}
    </div>
  );
}
