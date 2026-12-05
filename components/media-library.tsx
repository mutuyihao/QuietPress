"use client";

/* eslint-disable @next/next/no-img-element -- Admin media previews may point at private/custom storage URLs. */

import { useEffect, useReducer, useRef, useState, useTransition } from "react";
import {
  Check,
  Copy,
  ImageIcon,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { toast } from "@/components/ui/lazy-toast";
import type { StoredFile } from "@/lib/storage";
import type { ImageUploadConfig } from "@/lib/image-upload-config";
import type { StorageUsageOverview } from "@/lib/storage/usage";
import { Button } from "@/components/ui/button";
import { ImageUpload } from "@/components/image-upload";
import { MediaImageViewer } from "@/components/media-image-viewer";
import { Input } from "@/components/ui/input";
import { getApiErrorMessage, readApiJson } from "@/lib/api-client";
import { DEFAULT_LOCALE } from "@/lib/date-format";
import { cn } from "@/lib/utils";

interface MediaLibraryProps {
  mode?: "manage" | "select";
  uploadConfig?: ImageUploadConfig;
  onSelect?: (file: StoredFile) => void;
  showUsage?: boolean;
}

interface MediaCatalog {
  provider: string;
  files: StoredFile[];
  nextCursor: string | null;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return "未知大小";
  if (bytes === 0) return "0 B";
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

function formatDate(value: string | null): string {
  if (!value) return "未知时间";
  return new Intl.DateTimeFormat(DEFAULT_LOCALE, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

export function MediaLibrary({
  mode = "manage",
  uploadConfig,
  onSelect,
  showUsage = mode === "manage",
}: MediaLibraryProps) {
  const [query, setQuery] = useState("");
  const [browse, setBrowse] = useState<{
    query: string;
    cursors: (string | undefined)[];
    index: number;
  }>({
    query: "",
    cursors: [undefined],
    index: 0,
  });
  const [result, setResult] = useState<
    (MediaCatalog & { requestKey: string }) | null
  >(null);
  const [usage, setUsage] = useState<StorageUsageOverview | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revision, refresh] = useReducer((value: number) => value + 1, 0);
  const activeRequest = useRef<AbortController | null>(null);
  const usageRequest = useRef<AbortController | null>(null);
  const [previewFile, setPreviewFile] = useState<StoredFile | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [deletingPath, setDeletingPath] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const term = query.trim().toLowerCase();
  const cursor = browse.cursors[browse.index];
  const requestKey = JSON.stringify([browse.query, cursor, revision]);
  const catalog =
    result?.requestKey === requestKey && term === browse.query ? result : null;

  const reload = () => {
    activeRequest.current?.abort();
    usageRequest.current?.abort();
    setUsageLoading(false);
    setUsage(null);
    setLoadError(null);
    setBrowse({ query: term, cursors: [undefined], index: 0 });
    refresh();
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setBrowse((current) =>
        current.query === term
          ? current
          : { query: term, cursors: [undefined], index: 0 },
      );
    }, 250);
    return () => window.clearTimeout(timer);
  }, [term]);

  useEffect(() => () => usageRequest.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    activeRequest.current = controller;
    startTransition(async () => {
      try {
        const params = new URLSearchParams({ kind: "image", limit: "24" });
        if (browse.query) params.set("q", browse.query);
        if (cursor) params.set("cursor", cursor);
        const response = await fetch(`/api/admin/media?${params}`, { signal });
        const data = await readApiJson<MediaCatalog>(response);
        if (signal.aborted) return;
        setResult({ ...data, requestKey });
        setLoadError(null);
      } catch (err) {
        if (!signal.aborted) {
          setLoadError(err instanceof Error ? err.message : "读取媒体库失败");
        }
      } finally {
        if (activeRequest.current === controller) activeRequest.current = null;
      }
    });
    return () => controller.abort();
  }, [browse.query, cursor, requestKey]);

  const files = catalog?.files ?? [];

  const totalSize = files.reduce((sum, file) => sum + (file.size || 0), 0);
  const usageText =
    showUsage && usage?.usedBytes != null
      ? ` · 已用 ${formatBytes(usage.usedBytes)}`
      : "";

  const loadUsage = async () => {
    usageRequest.current?.abort();
    const controller = new AbortController();
    usageRequest.current = controller;
    setUsageLoading(true);
    try {
      const data = await readApiJson<{ usage: StorageUsageOverview }>(
        await fetch("/api/admin/media?usage=1", { signal: controller.signal }),
      );
      if (!controller.signal.aborted) {
        setUsage(data.usage);
        if (data.usage.usageError)
          toast.error("读取存储用量失败，请稍后重试。");
      }
    } catch (error) {
      if (!controller.signal.aborted)
        toast.error(
          error instanceof Error ? error.message : "读取存储用量失败",
        );
    } finally {
      if (!controller.signal.aborted) setUsageLoading(false);
    }
  };

  const copyUrl = async (file: StoredFile) => {
    await navigator.clipboard.writeText(file.url);
    setCopiedPath(file.path);
    window.setTimeout(() => setCopiedPath(null), 1200);
  };

  const deleteFile = (file: StoredFile) => {
    if (!window.confirm(`删除 ${file.name}？文章中的旧链接不会更新。`)) return;

    startTransition(async () => {
      try {
        setDeletingPath(file.path);
        const res = await fetch("/api/admin/media", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: file.path }),
        });
        if (!res.ok) {
          throw new Error(
            getApiErrorMessage(await res.json().catch(() => null), "删除失败"),
          );
        }
        setPreviewFile((current) =>
          current?.path === file.path ? null : current,
        );
        reload();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "删除失败");
      } finally {
        setDeletingPath(null);
      }
    });
  };

  return (
    <div className="space-y-4">
      <div className="admin-panel">
        <div className="flex flex-col gap-3 px-4 py-3 md:flex-row md:items-center md:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">图片文件</p>
            {catalog && (
              <p className="mt-1 truncate text-xs text-muted-foreground">
                本页 {files.length} 张 · {formatBytes(totalSize)}
                {catalog.provider ? ` · ${catalog.provider}` : ""}
                {usageText}
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {showUsage && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={loadUsage}
                disabled={usageLoading}
              >
                {usageLoading ? "正在统计…" : usage ? "更新用量" : "查看用量"}
              </Button>
            )}
            {mode === "manage" && uploadConfig && (
              <ImageUpload compact config={uploadConfig} onUploaded={reload} />
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={reload}
              disabled={isPending}
            >
              <RefreshCw
                className={cn("h-4 w-4", isPending && "animate-spin")}
              />
              刷新
            </Button>
          </div>
        </div>

        <div className="border-t border-border px-4 py-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              aria-label="搜索文件名或路径"
              value={query}
              maxLength={100}
              onChange={(event) => {
                setLoadError(null);
                setQuery(event.target.value);
              }}
              placeholder="搜索文件名或路径"
              className="h-8 pl-9 text-sm"
            />
          </div>
        </div>
      </div>

      {loadError && (
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
      )}
      {!catalog ? (
        !loadError && (
          <p
            role="status"
            className="py-8 text-center text-sm text-muted-foreground"
          >
            正在读取图片…
          </p>
        )
      ) : files.length === 0 ? (
        <div className="admin-empty p-8">
          <ImageIcon className="mx-auto h-8 w-8 text-muted-foreground/50" />
          <p className="mt-3 text-sm text-muted-foreground">
            {term
              ? catalog.nextCursor
                ? "本页未找到匹配的图片，可继续查找。"
                : "本页没有匹配的图片。"
              : catalog.nextCursor
                ? "本页没有图片，可继续读取。"
                : "本页暂无图片。"}
          </p>
        </div>
      ) : (
        <div
          className={cn(
            "grid gap-3",
            mode === "select"
              ? "grid-cols-2 md:grid-cols-3"
              : "grid-cols-2 md:grid-cols-4 xl:grid-cols-6",
          )}
        >
          {files.map((file) => (
            <div
              key={file.path}
              className="admin-panel group overflow-hidden rounded-lg"
            >
              <button
                type="button"
                onClick={() =>
                  mode === "select" ? onSelect?.(file) : setPreviewFile(file)
                }
                className={cn(
                  "relative block aspect-square w-full overflow-hidden bg-muted text-left",
                  mode === "select" ? "cursor-pointer" : "cursor-zoom-in",
                )}
                aria-label={
                  mode === "select"
                    ? `选择图片 ${file.name}`
                    : `查看图片 ${file.name}`
                }
              >
                <img
                  src={file.url}
                  alt={file.name}
                  className="h-full w-full object-cover transition-opacity duration-200 group-hover:opacity-95"
                  loading="lazy"
                />
                {mode === "select" && (
                  <span className="absolute inset-x-2 bottom-2 rounded-md border border-border bg-background/90 px-2 py-1 text-center text-xs font-medium text-foreground opacity-0 transition-opacity group-hover:opacity-100">
                    插入
                  </span>
                )}
                {mode === "manage" && (
                  <span className="absolute inset-x-2 bottom-2 rounded-md border border-border bg-background/90 px-2 py-1 text-center text-xs font-medium text-foreground opacity-0 transition-opacity group-hover:opacity-100">
                    查看大图
                  </span>
                )}
              </button>

              <div className="space-y-2 p-2.5">
                <div>
                  <p
                    className="truncate text-sm font-medium text-foreground"
                    title={file.name}
                  >
                    {file.name}
                  </p>
                  <p
                    className="truncate text-xs text-muted-foreground"
                    title={file.path}
                  >
                    {formatBytes(file.size)} · {formatDate(file.lastModified)}
                  </p>
                </div>
                <div className="flex items-center justify-end gap-1.5">
                  {mode === "select" ? (
                    <Button
                      type="button"
                      size="sm"
                      className="h-7 flex-1 text-xs"
                      onClick={() => onSelect?.(file)}
                    >
                      选择
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      onClick={() => copyUrl(file)}
                      aria-label={
                        copiedPath === file.path ? "已复制" : "复制链接"
                      }
                      title={copiedPath === file.path ? "已复制" : "复制链接"}
                    >
                      {copiedPath === file.path ? (
                        <Check className="h-4 w-4" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    onClick={() => deleteFile(file)}
                    disabled={deletingPath === file.path}
                    className="text-muted-foreground hover:text-destructive"
                    aria-label="删除图片"
                    title="删除图片"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {catalog && (
        <nav
          className="flex flex-wrap items-center justify-between gap-3"
          aria-label="媒体分页"
        >
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={browse.index === 0 || isPending}
            onClick={() => {
              setPreviewFile(null);
              setLoadError(null);
              setBrowse((current) => ({
                ...current,
                index: current.index - 1,
              }));
            }}
          >
            上一页
          </Button>
          <span className="text-xs text-muted-foreground" role="status">
            第 {browse.index + 1} 页 · 按路径浏览
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!catalog.nextCursor || isPending}
            onClick={() => {
              const next = catalog.nextCursor;
              if (!next) return;
              setPreviewFile(null);
              setLoadError(null);
              setBrowse((current) => ({
                ...current,
                cursors: [...current.cursors.slice(0, current.index + 1), next],
                index: current.index + 1,
              }));
            }}
          >
            {term ? "继续查找" : "下一页"}
          </Button>
        </nav>
      )}

      {mode === "manage" && (
        <MediaImageViewer
          file={previewFile}
          files={files}
          onFileChange={setPreviewFile}
        />
      )}
    </div>
  );
}
