import { createHash, randomUUID } from "node:crypto";
import type { DataClient } from "@/lib/db/data-client";
import { getActiveStorage } from "@/lib/storage/active";
import type { ResolveStorageProvider } from "@/lib/storage/types";
import {
  createMediaUrlRemapper,
  detectImageMime,
  getImageExtension,
  parseMarkdownImageSources,
} from "@/lib/migration/utils";
import { getDefaultSiteUrl } from "@/lib/env";
import { getInstallationConfig } from "@/lib/install/config";
import { fetchRemoteImage } from "@/lib/remote-image";
import {
  backupDataSchema,
  backupSchema,
  BACKUP_TABLES,
  MAX_BACKUP_BYTES,
  MAX_BACKUP_FILE_BYTES,
  type BackupData,
  type QuietPressBackup,
} from "./schema";

export class BackupValidationError extends Error {}
export class BackupRestoreUncertainError extends Error {
  constructor(cause: unknown) {
    super(
      "数据库恢复结果尚无法确认，已保留上传图片。请先检查目标站点内容，再决定是否重试；不要删除本次上传的媒体。",
      { cause },
    );
  }
}
const sha256 = (data: Buffer | string) =>
  createHash("sha256").update(data).digest("hex");
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}
function dataHash(data: BackupData) {
  return sha256(canonical(data));
}

function referencedUrls(data: BackupData) {
  const urls = new Set<string>();
  if (data.settings.default_og_image_url)
    urls.add(data.settings.default_og_image_url);
  for (const url of parseMarkdownImageSources(data.settings.about_content))
    urls.add(url);
  for (const post of data.posts) {
    if (post.cover_image_url) urls.add(post.cover_image_url);
    for (const url of parseMarkdownImageSources(post.content_markdown))
      urls.add(url);
  }
  for (const revision of data.post_revisions)
    for (const url of parseMarkdownImageSources(revision.content_markdown))
      urls.add(url);
  return urls;
}

export async function createBackup(
  db: DataClient,
  resolveStorage?: ResolveStorageProvider,
): Promise<QuietPressBackup> {
  const snapshot = await db.rpc("quietpress_export_backup");
  if (snapshot.error)
    throw new Error("无法读取完整备份，请检查数据库迁移与连接。");
  const data = backupDataSchema.parse(snapshot.data);
  if (Buffer.byteLength(JSON.stringify(data)) > MAX_BACKUP_BYTES - 512)
    throw new BackupValidationError(
      "完整备份超过 64 MiB，请使用数据库及存储原生快照。",
    );
  const { provider } = await getActiveStorage(db, resolveStorage);
  if (!provider.listFiles || !provider.readFile)
    throw new Error("当前存储不支持完整备份。");
  const library = await provider.listFiles();
  const byUrl = new Map(library.map((file) => [file.url, file]));
  const urls = referencedUrls(data);
  for (const file of library) urls.add(file.url);
  const backup: QuietPressBackup = {
    format: "quietpress-backup",
    version: 2,
    created_at: new Date().toISOString(),
    data,
    data_sha256: dataHash(data),
    files: [],
  };
  let estimatedBytes = Buffer.byteLength(JSON.stringify(backup));
  for (const url of urls) {
    const absolute = new URL(url, data.settings.base_url || getDefaultSiteUrl())
      .href;
    const item = byUrl.get(absolute);
    const buffer = item
      ? await provider.readFile(item.path, MAX_BACKUP_FILE_BYTES)
      : (await fetchRemoteImage(absolute, MAX_BACKUP_FILE_BYTES)).buffer;
    const contentType = detectImageMime(buffer);
    if (!contentType) throw new Error("备份包含无法识别的图片，导出已中止。");
    const file = {
      url,
      name: item?.name ?? `image.${getImageExtension(contentType)}`,
      content_type:
        contentType as QuietPressBackup["files"][number]["content_type"],
      sha256: sha256(buffer),
      data: buffer.toString("base64"),
    };
    estimatedBytes += Buffer.byteLength(JSON.stringify(file)) + 1;
    if (estimatedBytes > MAX_BACKUP_BYTES)
      throw new BackupValidationError(
        "完整备份超过 64 MiB，请使用数据库及存储原生快照。",
      );
    backup.files.push(file);
  }
  if (Buffer.byteLength(JSON.stringify(backup)) > MAX_BACKUP_BYTES)
    throw new BackupValidationError(
      "完整备份超过 64 MiB，请使用数据库及存储原生快照。",
    );
  return backup;
}

export function validateBackup(input: unknown): QuietPressBackup {
  const parsed = backupSchema.safeParse(input);
  if (!parsed.success)
    throw new BackupValidationError("备份格式或记录关联无效。");
  const backup = parsed.data;
  if (Buffer.byteLength(JSON.stringify(backup)) > MAX_BACKUP_BYTES)
    throw new BackupValidationError("备份超过 64 MiB。");
  if (backup.data_sha256 !== dataHash(backup.data))
    throw new BackupValidationError("内容校验失败，备份可能已损坏。");
  const urls = new Set<string>();
  for (const file of backup.files) {
    const bytes = Buffer.from(file.data, "base64");
    if (
      urls.has(file.url) ||
      bytes.length > MAX_BACKUP_FILE_BYTES ||
      bytes.toString("base64") !== file.data ||
      sha256(bytes) !== file.sha256 ||
      detectImageMime(bytes) !== file.content_type
    )
      throw new BackupValidationError("图片校验失败，备份可能已损坏。");
    urls.add(file.url);
  }
  for (const url of referencedUrls(backup.data))
    if (!urls.has(url))
      throw new BackupValidationError("备份缺少正文或历史修订引用的图片。");
  return backup;
}

export async function restoreBackup(
  db: DataClient,
  editorId: string,
  input: unknown,
  resolveStorage?: ResolveStorageProvider,
) {
  const backup = validateBackup(input);
  if (getInstallationConfig()?.provider === "d1") {
    const records: unknown[] = [backup.data.settings];
    for (const table of BACKUP_TABLES) records.push(...backup.data[table]);
    if (
      records.some((row) => Buffer.byteLength(JSON.stringify(row)) > 1_999_000)
    )
      throw new BackupValidationError(
        "备份中有记录超过 D1 的 2 MB 行限制，请缩小文章或选择其他数据库后恢复。",
      );
  }
  const current = await db.rpc("quietpress_export_backup");
  if (current.error) throw new Error("无法检查目标站点。");
  const target = backupDataSchema.parse(current.data);
  if (BACKUP_TABLES.some((table) => target[table].length))
    throw new BackupValidationError(
      "完整备份只能恢复到没有文章、标签、评论及订阅记录的空站。",
    );
  const { provider } = await getActiveStorage(db, resolveStorage);
  const paths: string[] = [];
  const map = new Map<string, string>();
  let restoreAttempted = false;
  let confirmedRollback = false;
  try {
    const folder = `backup/${randomUUID()}`;
    for (const file of backup.files) {
      const buffer = Buffer.from(file.data, "base64");
      const error = provider.validate(
        { type: file.content_type, size: buffer.length },
        { maxSizeBytes: MAX_BACKUP_FILE_BYTES },
      );
      if (error) throw new BackupValidationError(error);
      const uploaded = await provider.upload(
        buffer,
        `${randomUUID()}.${getImageExtension(file.content_type)}`,
        file.content_type,
        folder,
      );
      paths.push(uploaded.path);
      map.set(file.url, uploaded.url);
    }
    const remap = createMediaUrlRemapper(map);
    const data = structuredClone(backup.data);
    data.settings.about_content = remap(data.settings.about_content);
    if (data.settings.default_og_image_url)
      data.settings.default_og_image_url = remap(
        data.settings.default_og_image_url,
      );
    for (const post of data.posts) {
      post.content_markdown = remap(post.content_markdown);
      if (post.cover_image_url)
        post.cover_image_url = remap(post.cover_image_url);
    }
    for (const revision of data.post_revisions)
      revision.content_markdown = remap(revision.content_markdown);
    restoreAttempted = true;
    const restored = await db.rpc("quietpress_restore_backup", {
      payload: data,
      editor_id: editorId,
    });
    confirmedRollback = Boolean(
      restored.error &&
      /^(22|23|40|42501|P0001)/.test(restored.error.code ?? ""),
    );
    if (restored.error)
      throw new Error("恢复事务失败，未提交内容。请确认目标站点为空并重试。");
    if (!restored.data) throw new Error("恢复响应缺少事务结果。");
    return { counts: restored.data, files: paths.length };
  } catch (error) {
    if (restoreAttempted && !confirmedRollback)
      throw new BackupRestoreUncertainError(error);
    const cleanup = await Promise.allSettled(
      paths.map((path) => provider.delete(path)),
    );
    if (cleanup.some((result) => result.status === "rejected"))
      throw new Error(
        "恢复失败，部分新上传图片清理失败，请检查媒体库后重试。",
        { cause: error },
      );
    throw error;
  }
}
