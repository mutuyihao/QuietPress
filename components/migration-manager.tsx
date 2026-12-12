"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import {
  AlertTriangle,
  CheckCircle,
  Download,
  Loader2,
  Upload,
} from "lucide-react";
import { toast } from "@/components/ui/lazy-toast";
import type {
  ImportedMediaResult,
  MigrationPreview,
  MigrationPostAction,
  MigrationTagAction,
  QuietPressExportV1,
  MigrationImportOptions,
} from "@/lib/migration/types";
import { MAX_IMPORT_JSON_BYTES } from "@/lib/migration/limits";
import { getApiErrorMessage, readApiJson } from "@/lib/api-client";
import { DEFAULT_LOCALE } from "@/lib/date-format";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface ImportResult {
  operationId?: string;
  replayed?: boolean;
  cleanupNeedsReview?: boolean;
  database: {
    settings_imported?: boolean;
    tags_created?: number;
    tags_reused?: number;
    tags_updated?: number;
    posts_created?: number;
    posts_overwritten?: number;
    posts_skipped?: number;
    posts_duplicated?: number;
  };
  media: {
    uploaded: ImportedMediaResult[];
    failed: ImportedMediaResult[];
    skipped: ImportedMediaResult[];
  };
}

const PENDING_IMPORT_KEY = "quietpress_migration_pending_v1";
type ImportRequest = {
  operationId: string;
  package: QuietPressExportV1;
  options: MigrationImportOptions;
};
type PendingImport = {
  schema: 1;
  request: ImportRequest;
  fileName: string;
  createdAt: string;
  status: "unknown" | "rejected" | "cleanup" | "reused";
  error?: string;
  cleanupRequired?: boolean;
};

class ImportFailure extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

function readPendingImport(raw: string): PendingImport | null {
  const value = JSON.parse(raw);
  const request = value?.request;
  if (
    value?.schema !== 1 ||
    !request ||
    typeof request.operationId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      request.operationId,
    ) ||
    !request.package ||
    typeof request.package !== "object" ||
    !request.options ||
    typeof request.options.importSettings !== "boolean" ||
    typeof request.options.importMedia !== "boolean" ||
    !request.options.postActions ||
    typeof request.options.postActions !== "object" ||
    !request.options.tagActions ||
    typeof request.options.tagActions !== "object"
  )
    return null;
  return {
    schema: 1,
    request,
    fileName:
      typeof value.fileName === "string" ? value.fileName : "已保存的迁移包",
    createdAt: typeof value.createdAt === "string" ? value.createdAt : "",
    status: ["rejected", "cleanup", "reused"].includes(value.status)
      ? value.status
      : "unknown",
    error: typeof value.error === "string" ? value.error : undefined,
    cleanupRequired:
      value.cleanupRequired === true || value.status === "cleanup",
  };
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat(DEFAULT_LOCALE, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function getCandidatePackage(raw: unknown): QuietPressExportV1 {
  if (raw && typeof raw === "object" && "package" in raw) {
    return (raw as { package: QuietPressExportV1 }).package;
  }

  return raw as QuietPressExportV1;
}

async function readJsonFile(file: File): Promise<QuietPressExportV1> {
  if (file.size > MAX_IMPORT_JSON_BYTES) {
    throw new Error("导入包不能超过 10MB");
  }

  const text = await file.text();
  let raw: unknown;

  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("导入包必须是有效 JSON 文件");
  }

  return getCandidatePackage(raw);
}

async function fetchPreview(
  migrationPackage: QuietPressExportV1,
): Promise<MigrationPreview> {
  const response = await fetch("/api/admin/migration/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(migrationPackage),
  });
  return readApiJson<MigrationPreview>(response);
}

async function runImport(request: ImportRequest): Promise<ImportResult> {
  const response = await fetch("/api/admin/migration/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  const body = await response
    .clone()
    .json()
    .catch(() => null);
  if (!response.ok || body?.ok === false) {
    throw new ImportFailure(
      getApiErrorMessage(body, "导入请求失败，请核对原操作。"),
      typeof body?.error?.code === "string" ? body.error.code : undefined,
    );
  }
  const data = await readApiJson<{ result: ImportResult }>(response);
  if (
    !data?.result?.database ||
    !Array.isArray(data.result.media?.uploaded) ||
    !Array.isArray(data.result.media?.failed) ||
    !Array.isArray(data.result.media?.skipped)
  ) {
    throw new ImportFailure("未收到完整导入回执，请继续核对原操作。");
  }
  if (
    data.result.operationId &&
    data.result.operationId !== request.operationId
  ) {
    throw new ImportFailure("导入回执的操作 ID 不一致，请保留原操作核对。");
  }
  return data.result;
}

function ResultStat({
  label,
  value,
}: {
  label: string;
  value: number | boolean | undefined;
}) {
  return (
    <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-lg font-semibold text-foreground">
        {typeof value === "boolean" ? (value ? "是" : "否") : (value ?? 0)}
      </p>
    </div>
  );
}

function MediaResultList({
  title,
  items,
}: {
  title: string;
  items: ImportedMediaResult[];
}) {
  if (items.length === 0) return null;

  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium text-foreground">{title}</h3>
      <div className="max-h-52 overflow-auto rounded-lg border border-border">
        {items.map((item) => (
          <div
            key={`${item.originalUrl}-${item.importedUrl || item.error || item.path}`}
            className="border-b border-border px-3 py-2 text-xs last:border-b-0"
          >
            <p className="break-all text-foreground">{item.originalUrl}</p>
            {item.importedUrl && (
              <p className="mt-1 break-all text-muted-foreground">
                → {item.importedUrl}
              </p>
            )}
            {item.error && (
              <p className="mt-1 text-destructive">{item.error}</p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function MigrationManager() {
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState<PendingImport | null>(null);
  const pendingRef = useRef<PendingImport | null>(null);
  const importingRef = useRef(false);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [unreadablePending, setUnreadablePending] = useState<string | null>(
    null,
  );
  const [fileInputKey, setFileInputKey] = useState(0);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [migrationPackage, setMigrationPackage] =
    useState<QuietPressExportV1 | null>(null);
  const [preview, setPreview] = useState<MigrationPreview | null>(null);
  const [postActions, setPostActions] = useState<
    Record<string, MigrationPostAction>
  >({});
  const [tagActions, setTagActions] = useState<
    Record<string, MigrationTagAction>
  >({});
  const [importSettings, setImportSettings] = useState(true);
  const [importMedia, setImportMedia] = useState(true);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [isPreviewPending, startPreviewTransition] = useTransition();
  const [isImportPending, startImportTransition] = useTransition();
  const [isExportPending, startExportTransition] = useTransition();
  const locked =
    !ready ||
    Boolean(pending || result || unreadablePending) ||
    isImportPending;

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      try {
        const raw = sessionStorage.getItem(PENDING_IMPORT_KEY);
        if (raw) {
          let restored: PendingImport | null = null;
          try {
            restored = readPendingImport(raw);
          } catch {
            /* Keep the unreadable record for manual inspection. */
          }
          if (restored) {
            pendingRef.current = restored;
            setPending(restored);
            setSelectedFileName(restored.fileName);
          } else setUnreadablePending(raw);
        }
      } catch {
        setStorageWarning(
          "浏览器无法读取导入恢复记录。新操作仅能在本页保留，请下载操作信息后再离开。",
        );
      }
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const rememberPending = (next: PendingImport) => {
    pendingRef.current = next;
    setPending(next);
    try {
      sessionStorage.setItem(PENDING_IMPORT_KEY, JSON.stringify(next));
      setStorageWarning(null);
    } catch {
      setStorageWarning(
        "浏览器未能保存这次导入请求（可能超过存储容量）。目前仅本页保留原请求；请下载本次导入信息，刷新或关闭页面后不能保证恢复。",
      );
    }
  };
  const clearPending = () => {
    pendingRef.current = null;
    setPending(null);
    try {
      sessionStorage.removeItem(PENDING_IMPORT_KEY);
      setStorageWarning(null);
    } catch {
      setStorageWarning(
        "浏览器未能清除旧恢复记录；刷新后可能需要再次核对相同操作 ID。",
      );
    }
  };

  const downloadPending = () => {
    const snapshot = pendingRef.current;
    const raw = snapshot
      ? JSON.stringify(snapshot, null, 2)
      : unreadablePending;
    if (!raw) return;
    const url = URL.createObjectURL(
      new Blob([raw], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `quietpress-import-${snapshot?.request.operationId ?? "recovery"}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const beginNewImport = () => {
    if (
      importingRef.current ||
      (!result && pendingRef.current?.status !== "rejected")
    )
      return;
    clearPending();
    setResult(null);
    setPreview(null);
    setMigrationPackage(null);
    setSelectedFileName(null);
    setPostActions({});
    setTagActions({});
    setFileInputKey((value) => value + 1);
  };
  const downloadExport = () =>
    startExportTransition(async () => {
      try {
        const response = await fetch("/api/admin/migration/export");
        if (!response.ok) await readApiJson(response);
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement("a");
        link.href = url;
        link.download = "quietpress-export-v1.json";
        document.body.append(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        if (
          response.headers.get("X-QuietPress-Media-Library") === "unconfigured"
        ) {
          toast.warning(
            "来源站没有配置媒体存储。已导出站点内容和文章图片链接，媒体库未列举。",
          );
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "导出失败");
      }
    });

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (
      locked ||
      pendingRef.current ||
      importingRef.current ||
      isPreviewPending
    )
      return;
    const file = event.target.files?.[0];
    if (!file) return;

    setSelectedFileName(file.name);
    setMigrationPackage(null);
    setPreview(null);
    setResult(null);
    setPostActions({});
    setTagActions({});

    startPreviewTransition(async () => {
      try {
        const nextPackage = await readJsonFile(file);
        const nextPreview = await fetchPreview(nextPackage);

        setMigrationPackage(nextPackage);
        setPreview(nextPreview);
        setImportSettings(nextPreview.summary.settings);
        setImportMedia(nextPreview.summary.media > 0);
        setPostActions(
          Object.fromEntries(
            nextPreview.conflicts.posts.map((conflict) => [
              conflict.slug,
              "skip" as MigrationPostAction,
            ]),
          ),
        );
        setTagActions(
          Object.fromEntries(
            nextPreview.conflicts.tags.map((conflict) => [
              conflict.slug,
              "reuse" as MigrationTagAction,
            ]),
          ),
        );
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "导入包预检失败");
      }
    });
  };

  const handleImport = () => {
    if (!ready || importingRef.current || result || unreadablePending) return;
    let operation = pendingRef.current;
    if (!operation) {
      if (!migrationPackage || !preview) return;
      operation = {
        schema: 1,
        request: structuredClone({
          operationId: crypto.randomUUID(),
          package: migrationPackage,
          options: { importSettings, importMedia, postActions, tagActions },
        }),
        fileName: selectedFileName ?? "迁移包",
        createdAt: new Date().toISOString(),
        status: "unknown",
      };
    }
    const submitted = {
      ...operation,
      status: "unknown" as const,
      error: undefined,
    };
    rememberPending(submitted);
    importingRef.current = true;

    startImportTransition(async () => {
      try {
        const nextResult = await runImport(submitted.request);
        setResult({
          ...nextResult,
          operationId: nextResult.operationId ?? submitted.request.operationId,
          cleanupNeedsReview: submitted.cleanupRequired === true,
        });
        clearPending();
        toast.success(
          nextResult.replayed ? "已确认先前导入，无需再次导入。" : "导入完成",
        );
      } catch (error) {
        const code = error instanceof ImportFailure ? error.code : undefined;
        const message =
          error instanceof Error ? error.message : "导入结果尚未确认";
        const status =
          code === "MIGRATION_IMPORT_REJECTED"
            ? "rejected"
            : code === "IMPORT_REQUEST_REUSED"
              ? "reused"
              : [
                    "MIGRATION_IMPORT_CLEANUP_FAILED",
                    "MIGRATION_CLEANUP_FAILED",
                  ].includes(code ?? "")
                ? "cleanup"
                : "unknown";
        rememberPending({
          ...submitted,
          status,
          error: message,
          cleanupRequired: submitted.cleanupRequired || status === "cleanup",
        });
        toast.error(message);
      } finally {
        importingRef.current = false;
      }
    });
  };

  const updatePostAction = (slug: string, action: MigrationPostAction) => {
    if (locked || pendingRef.current) return;
    setPostActions((current) => ({ ...current, [slug]: action }));
  };

  const updateTagAction = (slug: string, action: MigrationTagAction) => {
    if (locked || pendingRef.current) return;
    setTagActions((current) => ({ ...current, [slug]: action }));
  };

  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Download className="h-4 w-4" />
              导出整站内容包
            </CardTitle>
            <CardDescription>
              导出文章、标签、站点内容设置和媒体引用清单。管理员账号、评论、订阅、统计和修订历史不会导出。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button onClick={downloadExport} disabled={isExportPending}>
              {isExportPending ? "正在导出…" : "下载 quietpress-export-v1.json"}
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Upload className="h-4 w-4" />
              导入内容包
            </CardTitle>
            <CardDescription>
              选择 QuietPress v1 JSON 包后会先预检冲突，确认后才会写入当前站点。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="migrationFile">迁移包 JSON 文件</Label>
              <Input
                key={fileInputKey}
                id="migrationFile"
                type="file"
                accept="application/json,.json"
                onChange={handleFileChange}
                disabled={isPreviewPending || locked}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              {selectedFileName
                ? `已选择：${selectedFileName}`
                : "最大 10MB；仅支持 QuietPress 自有导出包。"}
            </p>
            {isPreviewPending && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在预检导入包...
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      {storageWarning && (
        <p role="alert" className="text-sm text-destructive">
          {storageWarning}
        </p>
      )}

      {unreadablePending && (
        <Card role="region" aria-label="导入恢复记录异常">
          <CardHeader>
            <CardTitle>导入恢复记录无法读取</CardTitle>
            <CardDescription>
              请先下载记录核对之前的操作。本页保留这份记录，暂不创建新的导入。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button type="button" variant="outline" onClick={downloadPending}>
              下载本次导入信息
            </Button>
          </CardContent>
        </Card>
      )}

      {pending && (
        <Card role="region" aria-label="核对导入操作">
          <CardHeader>
            <CardTitle>
              {isImportPending
                ? "正在确认这次导入"
                : pending.status === "rejected"
                  ? "导入已确认回滚"
                  : "这次导入需要核对"}
            </CardTitle>
            <CardDescription>
              {pending.status === "rejected"
                ? "服务器已确认回滚。可以重试原请求，也可以明确开始新的导入后修改包或选项。"
                : pending.status === "cleanup"
                  ? "服务器报告媒体清理未完成，内容可能已提交。请保留操作 ID，继续核对原操作。"
                  : pending.status === "reused"
                    ? "此操作 ID 与服务器记录不一致。原包和选项已保留，请下载信息核对；本页不会为它自动生成新操作。"
                    : "原包和选项已锁定。继续核对会发送同一个操作 ID 和原请求，已提交的导入会返回原结果。"}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">
              迁移包：{pending.fileName}
            </p>
            <div className="space-y-2">
              <Label htmlFor="migration-operation-id">本次导入操作 ID</Label>
              <Input
                id="migration-operation-id"
                readOnly
                value={pending.request.operationId}
                className="font-mono text-xs"
              />
            </div>
            {pending.error && (
              <p role="alert" className="text-sm text-destructive">
                {pending.error}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={handleImport}
                disabled={isImportPending}
              >
                {isImportPending
                  ? "正在核对..."
                  : pending.status === "rejected"
                    ? "重试这次导入"
                    : "继续核对并重试"}
              </Button>
              <Button type="button" variant="outline" onClick={downloadPending}>
                下载本次导入信息
              </Button>
              {pending.status === "rejected" && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={beginNewImport}
                  disabled={isImportPending}
                >
                  开始新的导入
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {preview && (
        <Card>
          <CardHeader>
            <CardTitle>预检结果</CardTitle>
            <CardDescription>
              导出时间 {formatDate(preview.meta.exported_at)}
              {preview.meta.source_url
                ? ` · 来源 ${preview.meta.source_url}`
                : ""}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <ResultStat label="文章" value={preview.summary.posts} />
              <ResultStat label="标签" value={preview.summary.tags} />
              <ResultStat label="媒体引用" value={preview.summary.media} />
              <ResultStat label="站点设置" value={preview.summary.settings} />
              <ResultStat
                label="无效媒体 URL"
                value={preview.summary.invalidMediaUrls}
              />
            </div>

            {preview.warnings.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
                <div className="flex gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="space-y-1">
                    {preview.warnings.map((warning) => (
                      <p key={warning}>{warning}</p>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div className="grid gap-4 md:grid-cols-2">
              <label className="flex items-start gap-3 rounded-lg border border-border p-4">
                <Checkbox
                  checked={importSettings}
                  onCheckedChange={(checked) => {
                    if (!locked && !pendingRef.current)
                      setImportSettings(Boolean(checked));
                  }}
                  disabled={!preview.summary.settings || locked}
                />
                <span>
                  <span className="block text-sm font-medium text-foreground">
                    导入站点内容设置
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    导入站名、描述、关于页、社交链接、评论和上传配置。保留本站域名与存储后端，域名可在站点设置中单独修改。
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-3 rounded-lg border border-border p-4">
                <Checkbox
                  checked={importMedia}
                  onCheckedChange={(checked) => {
                    if (!locked && !pendingRef.current)
                      setImportMedia(Boolean(checked));
                  }}
                  disabled={preview.summary.media === 0 || locked}
                />
                <span>
                  <span className="block text-sm font-medium text-foreground">
                    重拉并上传媒体
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    从原公开 URL 拉取图片并上传到当前存储；失败时保留原 URL
                    并在结果中报告。
                  </span>
                </span>
              </label>
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <div className="space-y-3">
                <h3 className="text-sm font-medium text-foreground">
                  文章冲突
                </h3>
                {preview.conflicts.posts.length === 0 ? (
                  <p className="rounded-lg border border-border px-4 py-3 text-sm text-muted-foreground">
                    未发现与现有文章或历史链接冲突的地址。
                  </p>
                ) : (
                  <div className="space-y-2">
                    {preview.conflicts.posts.map((conflict) => (
                      <div
                        key={conflict.slug}
                        className="rounded-lg border border-border p-3"
                      >
                        <div className="mb-3 min-w-0">
                          <p className="truncate text-sm font-medium text-foreground">
                            {conflict.slug}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            导入：{conflict.importedTitle} · 现有：
                            {conflict.existingTitle}
                          </p>
                        </div>
                        <Select
                          value={postActions[conflict.slug] || "skip"}
                          onValueChange={(value) =>
                            updatePostAction(
                              conflict.slug,
                              value as MigrationPostAction,
                            )
                          }
                          disabled={locked}
                        >
                          <SelectTrigger
                            className="w-full"
                            aria-label={`文章 ${conflict.slug} 的导入方式`}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="skip">跳过导入</SelectItem>
                            {!conflict.redirect && (
                              <SelectItem value="overwrite">
                                覆盖现有文章
                              </SelectItem>
                            )}
                            <SelectItem value="duplicate">
                              另存为副本
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-3">
                <h3 className="text-sm font-medium text-foreground">
                  标签冲突
                </h3>
                {preview.conflicts.tags.length === 0 ? (
                  <p className="rounded-lg border border-border px-4 py-3 text-sm text-muted-foreground">
                    未发现同 slug 不同名标签。
                  </p>
                ) : (
                  <div className="space-y-2">
                    {preview.conflicts.tags.map((conflict) => (
                      <div
                        key={conflict.slug}
                        className="rounded-lg border border-border p-3"
                      >
                        <div className="mb-3 min-w-0">
                          <p className="truncate text-sm font-medium text-foreground">
                            {conflict.slug}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            导入：{conflict.importedName} · 现有：
                            {conflict.existingName}
                          </p>
                        </div>
                        <Select
                          value={tagActions[conflict.slug] || "reuse"}
                          onValueChange={(value) =>
                            updateTagAction(
                              conflict.slug,
                              value as MigrationTagAction,
                            )
                          }
                          disabled={locked}
                        >
                          <SelectTrigger
                            className="w-full"
                            aria-label={`标签 ${conflict.slug} 的导入方式`}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="reuse">复用现有标签</SelectItem>
                            <SelectItem value="overwrite">
                              覆盖标签名称
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="flex justify-end">
              <Button
                type="button"
                onClick={handleImport}
                disabled={locked || !migrationPackage}
              >
                {isImportPending && (
                  <Loader2 className="h-4 w-4 animate-spin" />
                )}
                {isImportPending
                  ? "正在导入..."
                  : result
                    ? "导入已确认"
                    : pending
                      ? "本次导入待确认"
                      : "确认并执行导入"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {result && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CheckCircle className="h-4 w-4 text-green-600" />
              导入结果
            </CardTitle>
            <CardDescription>
              {result.replayed
                ? "已确认先前导入，无需再次导入。下方展示同一次操作的完整结果。"
                : "内容已写入，缓存已刷新。媒体失败项不会阻断内容导入。"}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {result.operationId && (
              <p className="break-all text-xs text-muted-foreground">
                操作 ID：{result.operationId}
              </p>
            )}
            {result.cleanupNeedsReview && (
              <p role="alert" className="text-sm text-destructive">
                内容导入已确认。先前报告的媒体清理失败仍需按操作 ID
                检查；这次结果回放不代表遗留文件已清理。
              </p>
            )}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <ResultStat
                label="设置已导入"
                value={result.database.settings_imported}
              />
              <ResultStat
                label="新建标签"
                value={result.database.tags_created}
              />
              <ResultStat
                label="复用标签"
                value={result.database.tags_reused}
              />
              <ResultStat
                label="更新标签"
                value={result.database.tags_updated}
              />
              <ResultStat
                label="新建文章"
                value={result.database.posts_created}
              />
              <ResultStat
                label="覆盖文章"
                value={result.database.posts_overwritten}
              />
              <ResultStat
                label="跳过文章"
                value={result.database.posts_skipped}
              />
              <ResultStat
                label="副本文章"
                value={result.database.posts_duplicated}
              />
            </div>

            <div className="grid gap-5 lg:grid-cols-3">
              <MediaResultList
                title={`媒体已重拉 (${result.media.uploaded.length})`}
                items={result.media.uploaded}
              />
              <MediaResultList
                title={`媒体失败 (${result.media.failed.length})`}
                items={result.media.failed}
              />
              <MediaResultList
                title={`媒体跳过 (${result.media.skipped.length})`}
                items={result.media.skipped}
              />
            </div>
            <Button type="button" variant="outline" onClick={beginNewImport}>
              开始新的导入
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
