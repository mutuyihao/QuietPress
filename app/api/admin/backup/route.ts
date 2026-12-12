import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/admin-auth";
import { enforceAdminRateLimit } from "@/lib/admin-rate-limit";
import {
  apiError,
  apiInternalError,
  apiOk,
  withApiRoute,
} from "@/lib/api-response";
import { validateSameOriginRequest } from "@/lib/csrf";
import {
  BackupRestoreUncertainError,
  BackupStorageError,
  BackupValidationError,
  createBackup,
  restoreBackup,
} from "@/lib/backup/archive";
import { backupFileName, MAX_BACKUP_BYTES } from "@/lib/backup/schema";
import { revalidateAllContent } from "@/lib/blog/revalidation";

export const runtime = "nodejs";
export const maxDuration = 300;

async function authorize() {
  const session = await getAdminSession();
  if (!session) return { error: apiError("UNAUTHORIZED", "Unauthorized", 401) };
  const error = await enforceAdminRateLimit(session.user.id, {
    scope: "admin-backup",
    windowMs: 10 * 60_000,
    maxRequests: 5,
    message: "备份请求过于频繁，请稍后重试。",
  });
  return error ? { error } : { session };
}

export const GET = withApiRoute(
  "admin.backup.GET",
  async (request: Request) => {
    const auth = await authorize();
    if (auth.error) return auth.error;
    const omit = new URL(request.url).searchParams.get("omitViewEvents");
    if (omit !== null && omit !== "1" && omit !== "0")
      return apiError(
        "INVALID_BACKUP_MODE",
        "请选择有效的阅读记录备份方式。",
        400,
      );
    const omitViewEvents = omit === "1";
    try {
      const backup = await createBackup(auth.session!.supabase, undefined, {
        omitViewEvents,
      });
      return new NextResponse(JSON.stringify(backup), {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="${backupFileName(omitViewEvents)}"`,
          "Cache-Control": "private, no-store",
        },
      });
    } catch (error) {
      if (error instanceof BackupStorageError)
        return apiError("BACKUP_STORAGE_REQUIRED", error.message, 409);
      if (error instanceof BackupValidationError)
        return apiError("BACKUP_TOO_LARGE", error.message, 413);
      return apiInternalError(
        "BACKUP_EXPORT_FAILED",
        error,
        "无法生成完整备份。请检查数据库迁移、媒体文件和存储连接后重试。",
      );
    }
  },
);

export const POST = withApiRoute(
  "admin.backup.POST",
  async (request: Request) => {
    const csrf = validateSameOriginRequest(request);
    if (csrf) return csrf;
    const auth = await authorize();
    if (auth.error) return auth.error;
    if (Number(request.headers.get("content-length")) > MAX_BACKUP_BYTES)
      return apiError("BACKUP_TOO_LARGE", "备份不能超过 64 MiB。", 413);
    const reader = request.body?.getReader();
    if (!reader) return apiError("INVALID_BACKUP", "请选择备份文件。", 400);
    let size = 0;
    const chunks: Uint8Array[] = [];
    let input: unknown;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BACKUP_BYTES) {
          await reader.cancel();
          return apiError("BACKUP_TOO_LARGE", "备份不能超过 64 MiB。", 413);
        }
        chunks.push(value);
      }
      input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return apiError(
        "INVALID_BACKUP",
        "无法读取备份，请选择有效 JSON 文件。",
        400,
      );
    } finally {
      reader.releaseLock();
    }
    try {
      const result = await restoreBackup(
        auth.session!.supabase,
        auth.session!.user.id,
        input,
      );
      revalidateAllContent();
      return apiOk(result, {
        headers: { "Cache-Control": "private, no-store" },
      });
    } catch (error) {
      if (error instanceof BackupStorageError)
        return apiError("BACKUP_STORAGE_REQUIRED", error.message, 409);
      if (error instanceof BackupValidationError)
        return apiError("INVALID_BACKUP", error.message, 400);
      if (error instanceof BackupRestoreUncertainError)
        return apiError("BACKUP_RESTORE_UNCERTAIN", error.message, 503);
      return apiInternalError(
        "BACKUP_RESTORE_FAILED",
        error,
        "恢复未完成，请检查目标站点为空、数据库迁移和存储连接后重试。",
      );
    }
  },
);
