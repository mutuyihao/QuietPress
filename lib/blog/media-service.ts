import { randomUUID } from "node:crypto";
import type { BlogServiceContext } from "@/lib/blog-service";
import {
  getImageUploadConfig,
  getImageUploadMaxSizeBytes,
} from "@/lib/image-upload-config";
import { getAllowedImportImageMimeTypes } from "@/lib/migration/utils";
import { getActiveStorage } from "@/lib/storage/active";
import { processImageBuffer } from "@/lib/image-processing";

import { fetchRemoteImage } from "@/lib/remote-image";

export async function uploadBlogMediaFromUrl(
  context: BlogServiceContext,
  input: { url: string; folder?: string },
) {
  const activeStorage = await getActiveStorage(
    context.supabase,
    context.resolveStorage,
  );
  const uploadConfig = getImageUploadConfig(activeStorage.settings);
  const maxSizeBytes = getImageUploadMaxSizeBytes(uploadConfig);
  const { buffer, contentType } = await fetchRemoteImage(
    input.url,
    maxSizeBytes,
  );
  const processed = await processImageBuffer(buffer, contentType, uploadConfig);
  const validationError = activeStorage.provider.validate(
    { type: processed.contentType, size: processed.buffer.byteLength },
    { maxSizeBytes, allowedMimeTypes: getAllowedImportImageMimeTypes() },
  );

  if (validationError) throw new Error(validationError);

  const filename = `${Date.now()}-${randomUUID()}.${processed.extension}`;
  const result = await activeStorage.provider.upload(
    processed.buffer,
    filename,
    processed.contentType,
    input.folder || "mcp",
  );

  return {
    originalUrl: input.url,
    url: result.url,
    path: result.path,
    contentType: processed.contentType,
    size: processed.buffer.byteLength,
    provider: activeStorage.providerName,
  };
}
