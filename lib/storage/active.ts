import type { DataClient } from "@/lib/db/data-client";
import { getImageUploadConfig } from "@/lib/image-upload-config";
import type { SiteSettings } from "@/lib/types";
import {
  getStorageProvider,
  getStorageProviderEnvironmentStatus,
  normalizeStorageProvider,
  type StorageProviderName,
} from "@/lib/storage";
import type {
  StorageProvider,
  ResolveStorageProvider,
} from "@/lib/storage/types";

export interface ActiveStorage {
  providerName: StorageProviderName;
  provider: StorageProvider;
  settings: SiteSettings | null;
}

export async function getActiveStorage(
  db: DataClient,
  resolveStorage: ResolveStorageProvider = getStorageProvider,
): Promise<ActiveStorage> {
  const { data: settings } = await db
    .from("site_settings")
    .select("*")
    .eq("id", "main")
    .maybeSingle<SiteSettings>();

  const providerName = normalizeStorageProvider(
    settings?.storage_provider || process.env.STORAGE_PROVIDER || "supabase",
  );
  const providerStatus = getStorageProviderEnvironmentStatus(providerName);

  if (!providerStatus.configured) {
    throw new Error(
      `${providerStatus.label} is not configured: ${providerStatus.missingEnv.join(", ")}`,
    );
  }

  return {
    providerName,
    provider: await resolveStorage(providerName),
    settings,
  };
}

export function getActiveUploadConfig(settings: SiteSettings | null) {
  return getImageUploadConfig(settings);
}
