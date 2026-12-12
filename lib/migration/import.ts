import { fetchRemoteImage } from "@/lib/remote-image";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { DataClient } from "@/lib/db/data-client";
import {
  getImageUploadConfig,
  getImageUploadMaxSizeBytes,
  type ImageUploadConfig,
} from "@/lib/image-upload-config";
import { processImageBuffer } from "@/lib/image-processing";
import { getActiveStorage } from "@/lib/storage/active";
import type {
  StorageProvider,
  ResolveStorageProvider,
} from "@/lib/storage/types";
import {
  migrationImportOptionsSchema,
  quietPressExportV1Schema,
  type MigrationImportOperation,
  type ImportedMediaResult,
  type MigrationImportOptions,
  type QuietPressExportV1,
} from "@/lib/migration/types";
import {
  getAllowedImportImageMimeTypes,
  isHttpUrl,
  isSafeRemoteMediaUrl,
  mapWithConcurrency,
  parseMarkdownImageUrls,
  remapPackageMediaUrls,
  sanitizeFilenameFromUrl,
} from "@/lib/migration/utils";

interface MediaImportContext {
  provider: StorageProvider;
  maxSizeBytes: number;
  uploadConfig: ImageUploadConfig;
  folder: string;
}

interface QuietPressImportRpcResult {
  settings_imported?: boolean;
  tags_created?: number;
  tags_reused?: number;
  tags_updated?: number;
  posts_created?: number;
  posts_overwritten?: number;
  posts_skipped?: number;
  posts_duplicated?: number;
}

type MediaImportAttempt =
  | { status: "ok"; result: ImportedMediaResult }
  | { status: "failed"; result: ImportedMediaResult };

export interface QuietPressImportResult {
  operationId: string;
  attemptId: string;
  replayed: boolean;
  database: QuietPressImportRpcResult;
  media: {
    uploaded: ImportedMediaResult[];
    failed: ImportedMediaResult[];
    skipped: ImportedMediaResult[];
  };
}

export class MigrationImportUncertainError extends Error {
  readonly code = "MIGRATION_IMPORT_UNCERTAIN";
  constructor(
    public readonly operationId: string,
    public readonly attemptId?: string,
    cause?: unknown,
  ) {
    super(
      "尚无法确认导入是否提交，已保留本次上传文件。请使用同一操作标识重试核对结果。",
      { cause },
    );
    this.name = "MigrationImportUncertainError";
  }
}

export class MigrationImportRejectedError extends Error {
  readonly code = "MIGRATION_IMPORT_REJECTED";
  constructor(
    public readonly operationId: string,
    cause?: unknown,
  ) {
    super(
      "导入事务已拒绝且未提交，本次已确认的上传文件已清理。请检查导入数据后重试。",
      { cause },
    );
    this.name = "MigrationImportRejectedError";
  }
}

export class MigrationImportRequestReusedError extends Error {
  readonly code = "IMPORT_REQUEST_REUSED";
  constructor(public readonly operationId: string) {
    super(
      "此导入操作标识已用于其他导入包或选项，请核对原操作后为新的导入创建新标识。",
    );
    this.name = "MigrationImportRequestReusedError";
  }
}

export class MigrationImportCleanupError extends Error {
  readonly code = "MIGRATION_IMPORT_CLEANUP_FAILED";
  constructor(
    public readonly operationId: string,
    public readonly attemptId: string,
    public readonly provider: string | null,
    public readonly failedPaths: string[],
    public readonly committedResult?: QuietPressImportResult,
  ) {
    super(
      committedResult
        ? "导入已提交，但本次未采用的上传文件未能全部清理。请核对导入结果并处理剩余文件。"
        : "导入未提交，但本次上传文件未能全部清理。请处理剩余文件后重试。",
    );
    this.name = "MigrationImportCleanupError";
  }
}

const mediaResultSchema = z.object({
  originalUrl: z.string(),
  importedUrl: z.string().optional(),
  path: z.string().optional(),
  error: z.string().optional(),
});
const receiptSchema = z.object({
  operationId: z
    .string()
    .uuid()
    .transform((value) => value.toLowerCase()),
  attemptId: z
    .string()
    .uuid()
    .transform((value) => value.toLowerCase()),
  replayed: z.boolean(),
  result: z.object({
    database: z.object({
      settings_imported: z.boolean().optional(),
      tags_created: z.number().int().nonnegative().optional(),
      tags_reused: z.number().int().nonnegative().optional(),
      tags_updated: z.number().int().nonnegative().optional(),
      posts_created: z.number().int().nonnegative().optional(),
      posts_overwritten: z.number().int().nonnegative().optional(),
      posts_skipped: z.number().int().nonnegative().optional(),
      posts_duplicated: z.number().int().nonnegative().optional(),
    }),
    media: z.object({
      uploaded: z.array(mediaResultSchema),
      failed: z.array(mediaResultSchema),
      skipped: z.array(mediaResultSchema),
    }),
  }),
});

function parseReceipt(
  value: unknown,
  operationId: string,
): QuietPressImportResult {
  if (
    value &&
    typeof value === "object" &&
    "code" in value &&
    value.code === "IMPORT_REQUEST_REUSED"
  )
    throw new MigrationImportRequestReusedError(operationId);
  const receipt = receiptSchema.parse(value);
  if (receipt.operationId !== operationId)
    throw new Error("Unexpected import operation receipt");
  return {
    ...receipt.result,
    operationId,
    attemptId: receipt.attemptId,
    replayed: receipt.replayed,
  };
}

function canonicalJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJsonValue);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, canonicalJsonValue(entry)]),
    );
  return value;
}

function isConfirmedRollback(error: unknown): boolean {
  if (
    !error ||
    typeof error !== "object" ||
    !("code" in error) ||
    typeof error.code !== "string"
  )
    return false;
  // SQLSTATE data/constraint/access/serialization failures abort the RPC transaction.
  // Transport failures (including D1_ERROR and timeouts) never prove rollback.
  return (
    /^(?:22|23)[0-9A-Z]{3}$/.test(error.code) ||
    ["42501", "40001", "40P01"].includes(error.code)
  );
}

function collectPackageMediaUrls(
  migrationPackage: QuietPressExportV1,
): string[] {
  const urls = new Set<string>();

  for (const item of migrationPackage.media) {
    if (isHttpUrl(item.url)) urls.add(item.url);
  }

  if (migrationPackage.settings?.default_og_image_url) {
    urls.add(migrationPackage.settings.default_og_image_url);
  }

  if (migrationPackage.settings) {
    for (const url of parseMarkdownImageUrls(
      migrationPackage.settings.about_content,
    ))
      urls.add(url);
  }

  for (const post of migrationPackage.posts) {
    if (post.cover_image_url) urls.add(post.cover_image_url);
    for (const url of parseMarkdownImageUrls(post.content_markdown)) {
      urls.add(url);
    }
  }

  return Array.from(urls);
}

async function importOneMedia(
  url: string,
  context: MediaImportContext,
): Promise<ImportedMediaResult> {
  if (!isSafeRemoteMediaUrl(url)) {
    return {
      originalUrl: url,
      error: "Skipped unsafe or non-public media URL",
    };
  }

  const { buffer, contentType } = await fetchRemoteImage(
    url,
    context.maxSizeBytes,
  );
  const processed = await processImageBuffer(
    buffer,
    contentType,
    context.uploadConfig,
  );
  const validationError = context.provider.validate(
    { type: processed.contentType, size: processed.buffer.byteLength },
    {
      maxSizeBytes: context.maxSizeBytes,
      allowedMimeTypes: getAllowedImportImageMimeTypes(),
    },
  );

  if (validationError) {
    throw new Error(validationError);
  }

  const filename = sanitizeFilenameFromUrl(url, processed.contentType);
  const upload = await context.provider.upload(
    processed.buffer,
    filename,
    processed.contentType,
    context.folder,
  );

  return {
    originalUrl: url,
    importedUrl: upload.url,
    path: upload.path,
  };
}

async function importMedia(
  supabase: DataClient,
  migrationPackage: QuietPressExportV1,
  enabled: boolean,
  folder: string,
  resolveStorage?: ResolveStorageProvider,
): Promise<{
  urlMap: Record<string, string>;
  uploaded: ImportedMediaResult[];
  failed: ImportedMediaResult[];
  skipped: ImportedMediaResult[];
  cleanupPaths: string[];
  cleanupProvider: StorageProvider | null;
  providerName: string | null;
}> {
  if (!enabled) {
    return {
      urlMap: {},
      uploaded: [],
      failed: [],
      skipped: collectPackageMediaUrls(migrationPackage).map((url) => ({
        originalUrl: url,
        error: "Media import disabled",
      })),
      cleanupPaths: [],
      cleanupProvider: null,
      providerName: null,
    };
  }

  let activeStorage: Awaited<ReturnType<typeof getActiveStorage>>;
  try {
    activeStorage = await getActiveStorage(supabase, resolveStorage);
  } catch (error) {
    return {
      urlMap: {},
      uploaded: [],
      failed: collectPackageMediaUrls(migrationPackage).map((url) => ({
        originalUrl: url,
        error:
          error instanceof Error
            ? error.message
            : "Storage backend is not available",
      })),
      skipped: [],
      cleanupPaths: [],
      cleanupProvider: null,
      providerName: null,
    };
  }

  const uploadConfig = getImageUploadConfig(activeStorage.settings);
  const maxSizeBytes = getImageUploadMaxSizeBytes(uploadConfig);
  const context = {
    provider: activeStorage.provider,
    maxSizeBytes,
    uploadConfig,
    folder,
  };

  const urlMap: Record<string, string> = {};
  const uploaded: ImportedMediaResult[] = [];
  const failed: ImportedMediaResult[] = [];
  const skipped: ImportedMediaResult[] = [];
  const cleanupPaths: string[] = [];

  const mediaResults = await mapWithConcurrency<string, MediaImportAttempt>(
    collectPackageMediaUrls(migrationPackage),
    5,
    async (url) => {
      try {
        return {
          status: "ok" as const,
          result: await importOneMedia(url, context),
        };
      } catch (error) {
        const result: ImportedMediaResult = {
          originalUrl: url,
          error: error instanceof Error ? error.message : "Media import failed",
        };
        return {
          status: "failed" as const,
          result,
        };
      }
    },
  );

  for (const { status, result } of mediaResults) {
    if (result.importedUrl && result.path) {
      uploaded.push(result);
      cleanupPaths.push(result.path);
      urlMap[result.originalUrl] = result.importedUrl;
    } else if (status === "failed") {
      failed.push(result);
    } else {
      skipped.push(result);
    }
  }

  return {
    urlMap,
    uploaded,
    failed,
    skipped,
    cleanupPaths,
    cleanupProvider: activeStorage.provider,
    providerName: activeStorage.providerName,
  };
}

async function cleanupUploadedMedia(
  provider: StorageProvider | null,
  paths: string[],
  folder: string,
): Promise<string[]> {
  if (!paths.length) return [];
  if (!provider) return paths;
  const outcomes = await Promise.allSettled(
    paths.map(async (path) => {
      if (
        !path.startsWith(folder + "/") ||
        path.split("/").some((part) => part === "." || part === "..")
      )
        throw new Error("Media is outside this import attempt");
      await provider.delete(path);
    }),
  );
  return paths.filter((_path, index) => outcomes[index].status === "rejected");
}

export async function importQuietPressPackage(
  supabase: DataClient,
  migrationPackage: QuietPressExportV1,
  options: MigrationImportOptions,
  resolveStorage?: ResolveStorageProvider,
  operation?: MigrationImportOperation,
): Promise<QuietPressImportResult> {
  const identity = z
    .object({ operationId: z.string().uuid(), editorId: z.string().uuid() })
    .parse(operation);
  const operationId = identity.operationId.toLowerCase();
  const editorId = identity.editorId.toLowerCase();
  migrationPackage = quietPressExportV1Schema.parse(migrationPackage);
  options = migrationImportOptionsSchema.parse(options);
  const requestHash = createHash("sha256")
    .update(
      JSON.stringify(
        canonicalJsonValue({ version: 1, package: migrationPackage, options }),
      ),
    )
    .digest("hex");
  const readReceipt = async () => {
    const { data, error } = await supabase.rpc("quietpress_import_receipt", {
      editor_id: editorId,
      operation_id: operationId,
      request_hash: requestHash,
    });
    if (error) throw error;
    return data === null ? null : parseReceipt(data, operationId);
  };
  try {
    const existing = await readReceipt();
    if (existing) return existing;
  } catch (error) {
    if (error instanceof MigrationImportRequestReusedError) throw error;
    throw new MigrationImportUncertainError(operationId, undefined, error);
  }
  const attemptId = randomUUID();
  const folder = `migration/${operationId}/${attemptId}`;
  const media = await importMedia(
    supabase,
    migrationPackage,
    options.importMedia,
    folder,
    resolveStorage,
  );

  const choices = {
    postConflicts: options.postActions,
    tagConflicts: options.tagActions,
  };

  const cleanup = async (committedResult?: QuietPressImportResult) => {
    const failed = await cleanupUploadedMedia(
      media.cleanupProvider,
      media.cleanupPaths,
      folder,
    );
    if (failed.length)
      throw new MigrationImportCleanupError(
        operationId,
        attemptId,
        media.providerName,
        failed,
        committedResult,
      );
  };
  const settle = async (receipt: QuietPressImportResult) => {
    if (receipt.attemptId !== attemptId) await cleanup(receipt);
    return receipt;
  };
  let remappedPackage: QuietPressExportV1;
  try {
    remappedPackage = remapPackageMediaUrls(migrationPackage, media.urlMap);
  } catch (error) {
    await cleanup();
    throw new MigrationImportRejectedError(operationId, error);
  }
  let failure: unknown;
  let receipt: QuietPressImportResult | undefined;
  try {
    const { data, error } = await supabase.rpc("quietpress_import_v2", {
      payload: remappedPackage,
      choices,
      import_settings: options.importSettings,
      editor_id: editorId,
      operation_id: operationId,
      request_hash: requestHash,
      attempt_id: attemptId,
      media_result: {
        uploaded: media.uploaded,
        failed: media.failed,
        skipped: media.skipped,
      },
      media_provider: media.providerName,
    });
    if (error) throw error;
    receipt = parseReceipt(data, operationId);
  } catch (error) {
    failure = error;
  }
  if (receipt) return settle(receipt);

  let recovered: QuietPressImportResult | null;
  try {
    recovered = await readReceipt();
  } catch (error) {
    if (error instanceof MigrationImportRequestReusedError) {
      await cleanup();
      throw error;
    }
    throw new MigrationImportUncertainError(operationId, attemptId, error);
  }
  if (recovered) return settle(recovered);
  if (isConfirmedRollback(failure)) {
    await cleanup();
    throw new MigrationImportRejectedError(operationId, failure);
  }
  throw new MigrationImportUncertainError(operationId, attemptId, failure);
}
