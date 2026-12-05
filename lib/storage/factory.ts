import {
  getInstallationConfig,
  usesPlatformSecrets,
} from "@/lib/install/config";
import type { StorageProvider } from "./types";
import { normalizeStorageProvider, type StorageProviderName } from "./config";
import { createHash } from "node:crypto";
import { observeStorageProvider } from "@/lib/observability";

let cachedProvider: StorageProvider | null = null;
let cachedProviderName: string | null = null;

function supabaseUsageKey(config: unknown) {
  return (
    "supabase:" +
    createHash("sha256").update(JSON.stringify(config)).digest("hex")
  );
}

export async function getStorageProvider(
  providerOverride?: StorageProviderName,
): Promise<StorageProvider> {
  const provider = normalizeStorageProvider(
    providerOverride || process.env.STORAGE_PROVIDER || "supabase",
  );

  const config = getInstallationConfig();
  if (provider === "local") {
    if (!config || config.provider === "supabase" || usesPlatformSecrets())
      throw new Error("此部署没有本机媒体存储。");
    const { LocalStorage } = await import("./local");
    return observeStorageProvider(new LocalStorage());
  }
  if (provider === "supabase") {
    const { SupabaseStorage } = await import("./supabase");
    if (config && config.provider !== "supabase") {
      throw new Error("此站点不使用 Supabase Storage。");
    }
    const { createClient } = await import("@/lib/supabase/server");
    const supabase = await createClient();
    return observeStorageProvider(
      new SupabaseStorage(supabase, supabaseUsageKey(config)),
    );
  }

  if (cachedProvider && cachedProviderName === provider) {
    return observeStorageProvider(cachedProvider);
  }

  switch (provider) {
    case "s3":
    case "r2": {
      const { S3Storage } = await import("./s3");
      const endpoint = process.env.S3_ENDPOINT;
      const region = process.env.S3_REGION || "auto";
      const accessKeyId = process.env.S3_ACCESS_KEY_ID;
      const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
      const bucket = process.env.S3_BUCKET;
      const publicUrlBase = process.env.S3_PUBLIC_URL_BASE;

      if (
        !endpoint ||
        !accessKeyId ||
        !secretAccessKey ||
        !bucket ||
        !publicUrlBase
      ) {
        throw new Error(
          "STORAGE_PROVIDER=s3|r2 requires S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_BUCKET, S3_PUBLIC_URL_BASE. S3_REGION is optional and defaults to auto.",
        );
      }

      const providerInstance = new S3Storage(
        {
          endpoint,
          region,
          accessKeyId,
          secretAccessKey,
          bucket,
          publicUrlBase,
        },
        provider,
      );
      cachedProvider = providerInstance;
      cachedProviderName = provider;
      return observeStorageProvider(providerInstance);
    }
  }

  throw new Error(`Unsupported storage provider: ${provider}`);
}

// MCP authenticates its bearer token and checks the tool/resource scope before a
// handler calls this resolver. Supabase Auth browser cookies do not exist there.
export async function getMcpStorageProvider(
  name: StorageProviderName,
): Promise<StorageProvider> {
  if (name !== "supabase") return getStorageProvider(name);
  if (getInstallationConfig()?.provider !== "supabase")
    throw new Error("Supabase Storage is unavailable.");
  const { createSupabaseServiceClient } =
    await import("@/lib/supabase/service-sdk");
  const { SupabaseStorage } = await import("./supabase");
  return observeStorageProvider(
    new SupabaseStorage(
      createSupabaseServiceClient(),
      supabaseUsageKey(getInstallationConfig()),
    ),
  );
}

export function resetStorageProvider(): void {
  cachedProvider = null;
  cachedProviderName = null;
}
