import { createHash, randomUUID } from "node:crypto";
import type { DataClient } from "@/lib/db/data-client";
import { readStorageSelection } from "@/lib/storage/active";
import { getStorageProvider } from "@/lib/storage";
import type { ResolveStorageProvider, StoredFile } from "@/lib/storage/types";
import {
  createMediaUrlRemapper,
  detectImageMime,
  MediaRewriteError,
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
  MAX_BACKUP_ROWS,
  oversizedBackupTable,
  type BackupData,
  type QuietPressBackup,
} from "./schema";

export class BackupValidationError extends Error {}
export class BackupStorageError extends Error {}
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

async function backupStorage(
  db: DataClient,
  needsMedia: boolean,
  resolveStorage: ResolveStorageProvider = getStorageProvider,
) {
  const { settings, providerName, providerStatus } =
    await readStorageSelection(db);
  if (!settings) throw new BackupStorageError("无法读取站点的媒体存储配置。");
  if (providerStatus.configured) return resolveStorage(providerName);
  // D1 starts with R2 selected, even on a text-only site. A partial
  // configuration or a failed bucket request must never masquerade as empty.
  if (
    !needsMedia &&
    getInstallationConfig()?.provider === "d1" &&
    providerName === "r2" &&
    providerStatus.requiredEnv.length === providerStatus.missingEnv.length
  )
    return null;
  throw new BackupStorageError(
    needsMedia
      ? "内容包含图片，请配置媒体存储后再备份或恢复。"
      : "媒体存储配置不完整，无法确认媒体库内容。请检查配置后重试。",
  );
}

function planFiles(
  sources: Set<string>,
  base: string,
  library: StoredFile[],
  local: boolean,
) {
  const byUrl = new Map(library.map((file) => [file.url, file]));
  for (const file of library) sources.add(file.url);
  const files = new Map<
    string,
    { absolute: string; item?: StoredFile; urls: string[] }
  >();
  for (const source of sources) {
    const parsed = new URL(source, base);
    // Only files known to the local provider have a query-independent identity.
    // Remote transforms and signed URLs must keep their entire URL.
    const item =
      local &&
      parsed.pathname.startsWith("/media/") &&
      !parsed.username &&
      !parsed.password
        ? byUrl.get(parsed.origin + parsed.pathname)
        : byUrl.get(parsed.href);
    const key = local && item ? item.url : source;
    const group = files.get(key);
    if (group) group.urls.push(source);
    else files.set(key, { absolute: parsed.href, item, urls: [source] });
  }
  if (files.size > MAX_BACKUP_ROWS)
    throw new BackupValidationError(
      "媒体文件超过 50,000 个，请使用数据库及存储原生快照。",
    );
  return files.values();
}

function verifyAliases(file: QuietPressBackup["files"][number]) {
  const sources = [file.url, ...(file.aliases ?? [])];
  if (sources.length === 1) return sources;
  // The media inventory includes the absolute URL of every local object.
  const base = sources.find((source) => URL.canParse(source));
  const canonical = base && URL.parse(base);
  if (
    !canonical ||
    !["https:", "http:"].includes(canonical.protocol) ||
    !canonical.pathname.startsWith("/media/") ||
    sources.some((source) => {
      const url = URL.parse(source, canonical.origin);
      return (
        !url ||
        url.username ||
        url.password ||
        url.origin !== canonical.origin ||
        url.pathname !== canonical.pathname
      );
    })
  )
    throw new BackupValidationError("备份图片的地址与别名不一致。");
  return sources;
}

export async function createBackup(
  db: DataClient,
  resolveStorage?: ResolveStorageProvider,
  { omitViewEvents = false }: { omitViewEvents?: boolean } = {},
): Promise<QuietPressBackup> {
  const snapshot = await db.rpc(
    omitViewEvents
      ? "quietpress_export_backup_without_view_events"
      : "quietpress_export_backup",
  );
  const table = snapshot.error
    ? BACKUP_TABLES.find(
        (name) => snapshot.error?.code === `BACKUP_ROW_LIMIT:${name}`,
      )
    : oversizedBackupTable(snapshot.data);
  if (table)
    throw new BackupValidationError(
      table === "view_events"
        ? "逐次阅读记录（view_events）超过 50,000 条。可勾选“保留阅读总数，省略逐次记录”重新导出。要保留全部明细，请使用数据库及存储原生快照。"
        : `${table} 表超过每表 50,000 条的备份上限，请使用数据库及存储原生快照。`,
    );
  if (snapshot.error)
    throw new Error("无法读取完整备份，请检查数据库迁移与连接。");
  const data = backupDataSchema.parse(snapshot.data);
  if (Boolean(data.view_events_omitted) !== omitViewEvents)
    throw new Error("阅读记录备份模式与请求不一致，已中止导出。");
  if (Buffer.byteLength(JSON.stringify(data)) > MAX_BACKUP_BYTES - 512)
    throw new BackupValidationError(
      "完整备份超过 64 MiB，请使用数据库及存储原生快照。",
    );
  const sources = referencedUrls(data);
  const provider = await backupStorage(db, sources.size > 0, resolveStorage);
  const backup: QuietPressBackup = {
    format: "quietpress-backup",
    version: 2,
    created_at: new Date().toISOString(),
    data,
    data_sha256: dataHash(data),
    files: [],
  };
  if (!provider) return backup;
  if (!provider.listFiles || !provider.readFile)
    throw new Error("当前存储不支持完整备份。");
  const library = await provider.listFiles();
  const files = planFiles(
    sources,
    data.settings.base_url || getDefaultSiteUrl(),
    library,
    provider.name === "local",
  );
  let estimatedBytes = Buffer.byteLength(JSON.stringify(backup));
  for (const {
    absolute,
    item,
    urls: [url, ...aliases],
  } of files) {
    const buffer = item
      ? await provider.readFile(item.path, MAX_BACKUP_FILE_BYTES)
      : (await fetchRemoteImage(absolute, MAX_BACKUP_FILE_BYTES)).buffer;
    const contentType = detectImageMime(buffer);
    if (!contentType) throw new Error("备份包含无法识别的图片，导出已中止。");
    const file = {
      url,
      ...(aliases.length ? { aliases } : {}),
      name: item?.name ?? `image.${getImageExtension(contentType)}`,
      content_type:
        contentType as QuietPressBackup["files"][number]["content_type"],
      sha256: sha256(buffer),
      data: buffer.toString("base64"),
    };
    verifyAliases(file);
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
      bytes.length > MAX_BACKUP_FILE_BYTES ||
      bytes.toString("base64") !== file.data ||
      sha256(bytes) !== file.sha256 ||
      detectImageMime(bytes) !== file.content_type
    )
      throw new BackupValidationError("图片校验失败，备份可能已损坏。");
    for (const url of verifyAliases(file)) {
      if (urls.has(url))
        throw new BackupValidationError("备份包含重复的图片地址。");
      urls.add(url);
    }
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
  const provider = backup.files.length
    ? await backupStorage(db, true, resolveStorage)
    : null;
  const paths: string[] = [];
  const map = new Map<string, string>();
  let restoreAttempted = false;
  let confirmedRollback = false;
  try {
    const folder = `backup/${randomUUID()}`;
    for (const file of backup.files) {
      if (!provider) throw new BackupStorageError("请先配置目标站的媒体存储。");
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
      for (const source of verifyAliases(file)) {
        if (!file.aliases?.length) map.set(source, uploaded.url);
        else {
          const original = new URL(source, uploaded.url);
          const destination = new URL(uploaded.url);
          if (!destination.search) destination.search = original.search;
          destination.hash = original.hash;
          map.set(source, destination.href);
        }
      }
    }
    const remap = createMediaUrlRemapper(map);
    const data = structuredClone(backup.data);
    data.settings.about_content = remap(data.settings.about_content);
    if (data.settings.default_og_image_url)
      data.settings.default_og_image_url = map.get(
        data.settings.default_og_image_url,
      )!;
    for (const post of data.posts) {
      post.content_markdown = remap(post.content_markdown);
      if (post.cover_image_url)
        post.cover_image_url = map.get(post.cover_image_url)!;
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
      provider ? paths.map((path) => provider.delete(path)) : [],
    );
    if (cleanup.some((result) => result.status === "rejected"))
      throw new Error(
        "恢复失败，部分新上传图片清理失败，请检查媒体库后重试。",
        { cause: error },
      );
    if (error instanceof MediaRewriteError)
      throw new BackupValidationError(error.message);
    throw error;
  }
}
