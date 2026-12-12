export type PostWriteErrorCode =
  | "INVALID_SCHEDULE"
  | "TAG_SELECTION_INVALID"
  | "POST_CONFLICT"
  | "POST_NOT_FOUND"
  | "REQUEST_ID_REUSED";

const messages: Record<PostWriteErrorCode, string> = {
  INVALID_SCHEDULE: "请选择未来的计划发布时间，当前输入已保留。",
  TAG_SELECTION_INVALID: "所选标签已失效，请移除后重新保存。当前输入已保留。",
  POST_CONFLICT:
    "文章已在其他窗口或客户端更新。请先重新读取文章并合并修改，再使用新版本保存。",
  POST_NOT_FOUND: "文章不存在或已被删除，请保留本地草稿后重新检查。",
  REQUEST_ID_REUSED:
    "此保存请求标识已用于其他内容。请确认先前保存结果，再为新的修改生成请求标识。",
};

export class PostWriteError extends Error {
  constructor(
    public readonly code: PostWriteErrorCode,
    public readonly invalidTagIds?: string[],
  ) {
    super(messages[code]);
    this.name = "PostWriteError";
  }
}

export interface PostWriteResult {
  id: string;
  slug: string;
  contentVersion: string;
  replayed: boolean;
}

export interface CreatePostWriteOptions {
  requestId: string;
  /** Internal callers may supply a hash of validated input before resolving mutable references. */
  requestHash?: string;
}

export interface UpdatePostWriteOptions extends CreatePostWriteOptions {
  expectedVersion: string;
}

export function normalizePostWriteUuid(value: string): string {
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase()
    : value;
}
