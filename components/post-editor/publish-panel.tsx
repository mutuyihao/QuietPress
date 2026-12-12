import { formatDateTime } from "@/lib/date-format";
import {
  defaultPublicationScan,
  localScheduleInput,
  readLocalSchedule,
  scheduleInstant,
} from "@/lib/post-schedule";
import type { PostStatus } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

interface PublishPanelProps {
  status: PostStatus;
  isPending: boolean;
  savedStatus?: PostStatus;
  scheduledAt: string;
  ready: boolean;
  retrying: boolean;
  cronConfigured: boolean;
  onScheduleChange: (value: string) => void;
  showDelete: boolean;
  onStatusChange: (status: PostStatus) => void;
  onCancel: () => void;
  onDelete: () => void;
  onShowDeleteChange: (showDelete: boolean) => void;
}

export function PublishPanel({
  status,
  isPending,
  savedStatus,
  scheduledAt,
  ready,
  retrying,
  cronConfigured,
  onScheduleChange,
  showDelete,
  onStatusChange,
  onCancel,
  onDelete,
  onShowDeleteChange,
}: PublishPanelProps) {
  const instant = scheduleInstant(scheduledAt);
  const localZone = ready
    ? Intl.DateTimeFormat().resolvedOptions().timeZone
    : "";
  return (
    <section className="admin-panel p-4">
      <h2 className="mb-4 text-sm font-medium text-foreground">发布</h2>

      <div className="space-y-2">
        <Label htmlFor="status">状态</Label>
        <select
          id="status"
          value={status}
          onChange={(event) => onStatusChange(event.target.value as PostStatus)}
          className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
        >
          <option value="draft">草稿</option>
          <option value="scheduled">计划发布</option>
          <option value="published">已发布</option>
          <option value="archived">已归档</option>
        </select>
        {status === "scheduled" && (
          <div className="space-y-2 pt-2 text-xs leading-relaxed text-muted-foreground">
            <Label htmlFor="scheduled-at">计划发布时间</Label>
            <input
              id="scheduled-at"
              type="datetime-local"
              required={!retrying}
              value={ready ? localScheduleInput(instant) : ""}
              onChange={(event) =>
                onScheduleChange(readLocalSchedule(event.target.value))
              }
              aria-describedby="schedule-zone schedule-help"
              className="block h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm text-foreground"
            />
            <p id="schedule-zone">
              本地时区 {localZone}
              {instant && (
                <>
                  <br />
                  对应{" "}
                  <time dateTime={instant}>
                    {instant.slice(0, 16).replace("T", " ")} UTC
                  </time>
                </>
              )}
            </p>
            <p id="schedule-help">
              默认每天 UTC 12:00 扫描一次。自托管需另配定时任务。
              {ready && instant && (
                <>
                  按默认计划，首次到期扫描为本地{" "}
                  {formatDateTime(defaultPublicationScan(instant), {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                  。
                </>
              )}
            </p>
            {!cronConfigured && (
              <p role="alert" className="text-destructive">
                未配置
                CRON_SECRET。可以保存计划，配置密钥并启用调度后才能自动发布。
              </p>
            )}
            {savedStatus === "published" && (
              <p role="alert">保存计划后，此文将暂时下线，直到定时任务发布。</p>
            )}
            {savedStatus === "scheduled" && (
              <button
                type="button"
                className="text-foreground underline underline-offset-4"
                onClick={() => onStatusChange("draft")}
              >
                取消计划，改为草稿
              </button>
            )}
          </div>
        )}
        {savedStatus === "scheduled" && status !== "scheduled" && (
          <p className="text-xs text-muted-foreground">
            {status === "published"
              ? "更新后立即发布。"
              : "更新后取消原发布计划。"}
          </p>
        )}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" disabled={isPending}>
          {isPending ? "保存中..." : savedStatus ? "更新" : "创建"}
        </Button>
      </div>

      {savedStatus &&
        (showDelete ? (
          <div className="mt-3 flex items-center gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={onDelete}
              disabled={isPending}
              className="flex-1"
            >
              删除
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onShowDeleteChange(false)}
              className="flex-1"
            >
              保留
            </Button>
          </div>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onShowDeleteChange(true)}
            className="mt-3 w-full text-muted-foreground hover:text-destructive"
          >
            删除文章
          </Button>
        ))}
    </section>
  );
}
