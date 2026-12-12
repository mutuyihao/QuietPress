"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { readApiJson } from "@/lib/api-client";
import {
  MAX_BACKUP_BYTES,
  backupFileName,
  backupSchema,
  type QuietPressBackup,
} from "@/lib/backup/schema";

export function BackupManager() {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<QuietPressBackup | null>(null);
  const [omitViewEvents, setOmitViewEvents] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function choose(selected: File | null) {
    setFile(null);
    setPreview(null);
    setMessage("");
    setError("");
    if (!selected) return;
    setBusy(true);
    try {
      if (selected.size > MAX_BACKUP_BYTES)
        throw new Error("备份不能超过 64 MiB。");
      const parsed = backupSchema.safeParse(JSON.parse(await selected.text()));
      if (!parsed.success)
        throw new Error(
          "请选择有效的 QuietPress v2 备份。v1 内容包请使用上方迁移工具。",
        );
      setFile(selected);
      setPreview(parsed.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法读取备份。");
    } finally {
      setBusy(false);
    }
  }
  async function download() {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const response = await fetch(
        omitViewEvents
          ? "/api/admin/backup?omitViewEvents=1"
          : "/api/admin/backup",
      );
      if (!response.ok) await readApiJson(response);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = backupFileName(omitViewEvents);
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage(
        omitViewEvents
          ? "内容备份已下载，已省略逐次阅读记录。"
          : "完整备份已下载。",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "备份失败。");
    } finally {
      setBusy(false);
    }
  }
  async function restore() {
    if (!file) return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const result = await readApiJson<{ files: number }>(
        await fetch("/api/admin/backup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: file,
        }),
      );
      setMessage(`内容已恢复，包含 ${result.files} 个媒体文件。`);
      setFile(null);
      setPreview(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "恢复失败。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>内容备份与恢复</CardTitle>
        <CardDescription>
          保存文章、标签、评论、修订、旧链接、订阅记录、阅读记录及原始图片。恢复时保留目标站点的域名、管理员和存储配置。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Checkbox
              id="omit-view-events"
              checked={omitViewEvents}
              onCheckedChange={(checked) => setOmitViewEvents(checked === true)}
              disabled={busy}
              aria-describedby="omit-view-events-help"
            />
            <Label htmlFor="omit-view-events">保留阅读总数，省略逐次记录</Label>
          </div>
          <p
            id="omit-view-events-help"
            className="text-sm text-muted-foreground"
          >
            阅读记录超过 50,000
            条时可勾选。每篇文章的阅读总数仍会保留，恢复后无法查看备份前的每日趋势。
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={download}
          >
            {busy
              ? "正在处理…"
              : omitViewEvents
                ? "下载不含阅读明细的备份"
                : "下载完整备份"}
          </Button>
          <p className="text-sm text-muted-foreground">
            备份含评论邮箱等私密内容，请妥善保存。单包最多 64
            MiB；部署平台可能有更低的上传限制。
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="backup-file">从备份恢复</Label>
          <Input
            id="backup-file"
            type="file"
            accept=".json,application/json"
            disabled={busy}
            aria-describedby="backup-help"
            onChange={(event) => void choose(event.target.files?.[0] ?? null)}
          />
          <p id="backup-help" className="text-sm text-muted-foreground">
            仅支持恢复到空站。服务端会校验内容和图片，校验失败不会写入。原站点离线也可恢复。
          </p>
        </div>
        {preview && (
          <div className="space-y-3">
            <p className="text-sm">
              包含 {preview.data.posts.length} 篇文章、
              {preview.data.comments.length} 条评论、
              {preview.data.post_revisions.length} 条修订和{" "}
              {preview.files.length} 个媒体文件。
            </p>
            {preview.data.view_events_omitted && (
              <p role="status" className="text-sm font-medium">
                此备份仅保留每篇文章的阅读总数，不含逐次阅读记录。恢复后无法查看备份前的每日趋势。
              </p>
            )}
            <Button type="button" disabled={busy} onClick={restore}>
              确认恢复到空站
            </Button>
          </div>
        )}
        {message && (
          <p role="status" className="text-sm">
            {message}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
