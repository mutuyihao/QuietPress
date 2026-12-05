import { formatDateTime } from "@/lib/date-format";
import type { Post, PostStatus } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

interface PublishPanelProps {
  status: PostStatus;
  isPending: boolean;
  post?: Pick<Post, "status" | "published_at">;
  showDelete: boolean;
  onStatusChange: (status: PostStatus) => void;
  onCancel: () => void;
  onDelete: () => void;
  onShowDeleteChange: (showDelete: boolean) => void;
}

export function PublishPanel({
  status,
  isPending,
  post,
  showDelete,
  onStatusChange,
  onCancel,
  onDelete,
  onShowDeleteChange,
}: PublishPanelProps) {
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
          {post?.status === "scheduled" && (
            <option value="scheduled">已计划</option>
          )}
          <option value="published">已发布</option>
          <option value="archived">已归档</option>
        </select>
        {status === "scheduled" && (
          <p className="text-xs text-muted-foreground">
            {post?.published_at &&
            Number.isFinite(Date.parse(post.published_at)) ? (
              <>
                计划时间{" "}
                <time dateTime={post.published_at}>
                  {formatDateTime(post.published_at, {
                    dateStyle: "medium",
                    timeStyle: "short",
                    timeZone: "UTC",
                  })}{" "}
                  UTC
                </time>
                ，到期后由定时任务发布。
              </>
            ) : (
              "未设置计划时间。"
            )}
          </p>
        )}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" disabled={isPending}>
          {isPending ? "保存中..." : post ? "更新" : "创建"}
        </Button>
      </div>

      {post &&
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
