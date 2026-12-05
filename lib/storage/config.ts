import {
  getInstallationConfig,
  usesPlatformSecrets,
} from "@/lib/install/config";

export const STORAGE_PROVIDER_NAMES = [
  "supabase",
  "s3",
  "r2",
  "local",
] as const;

export type StorageProviderName = (typeof STORAGE_PROVIDER_NAMES)[number];

export interface StorageProviderEnvironmentStatus {
  provider: StorageProviderName;
  label: string;
  configured: boolean;
  requiredEnv: string[];
  missingEnv: string[];
  description: string;
}

type RequiredEnvGroup = string | string[];

const PROVIDER_LABELS: Record<StorageProviderName, string> = {
  local: "本机媒体目录",
  supabase: "Supabase Storage",
  s3: "S3-compatible",
  r2: "Cloudflare R2",
};

const PROVIDER_DESCRIPTIONS: Record<StorageProviderName, string> = {
  local: "图片保存在站点持久数据目录的 media 子目录。",
  supabase: "默认存储桶 blog-images，适合快速部署和小型站点。",
  s3: "兼容 AWS S3、MinIO、Backblaze B2 等 S3 API 服务。",
  r2: "Cloudflare R2，使用 S3 兼容 API，适合配合自定义 CDN 域名。",
};

const PROVIDER_REQUIRED_ENV: Record<StorageProviderName, RequiredEnvGroup[]> = {
  local: [],
  supabase: [
    "NEXT_PUBLIC_SUPABASE_URL",
    ["NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"],
  ],
  s3: [
    "S3_ENDPOINT",
    "S3_ACCESS_KEY_ID",
    "S3_SECRET_ACCESS_KEY",
    "S3_BUCKET",
    "S3_PUBLIC_URL_BASE",
  ],
  r2: [
    "S3_ENDPOINT",
    "S3_ACCESS_KEY_ID",
    "S3_SECRET_ACCESS_KEY",
    "S3_BUCKET",
    "S3_PUBLIC_URL_BASE",
  ],
};

function formatRequiredEnv(group: RequiredEnvGroup): string {
  return Array.isArray(group) ? group.join(" or ") : group;
}

function hasRequiredEnv(group: RequiredEnvGroup): boolean {
  return Array.isArray(group)
    ? group.some((key) => Boolean(process.env[key]))
    : Boolean(process.env[group]);
}

export function normalizeStorageProvider(value: unknown): StorageProviderName {
  return STORAGE_PROVIDER_NAMES.includes(value as StorageProviderName)
    ? (value as StorageProviderName)
    : "supabase";
}

export function getStorageProviderLabel(provider: StorageProviderName): string {
  return PROVIDER_LABELS[provider];
}

export function getStorageProviderEnvironmentStatus(
  provider: StorageProviderName,
): StorageProviderEnvironmentStatus {
  const config = getInstallationConfig();
  const localAvailable =
    config && config.provider !== "supabase" && !usesPlatformSecrets();
  if (
    (provider === "supabase" && config && config.provider !== "supabase") ||
    (provider === "local" && !localAvailable)
  ) {
    return {
      provider,
      label: PROVIDER_LABELS[provider],
      configured: false,
      requiredEnv: [],
      missingEnv: [],
      description: "当前部署不可使用此存储后端。",
    };
  }
  const requiredEnvGroups = PROVIDER_REQUIRED_ENV[provider];
  const requiredEnv = requiredEnvGroups.map(formatRequiredEnv);
  const missingEnv =
    provider === "supabase" && config?.provider === "supabase"
      ? []
      : requiredEnvGroups
          .filter((group) => !hasRequiredEnv(group))
          .map(formatRequiredEnv);

  return {
    provider,
    label: PROVIDER_LABELS[provider],
    configured: missingEnv.length === 0,
    requiredEnv,
    missingEnv,
    description: PROVIDER_DESCRIPTIONS[provider],
  };
}

export function getAllStorageProviderEnvironmentStatuses(): StorageProviderEnvironmentStatus[] {
  const config = getInstallationConfig();
  const providers = STORAGE_PROVIDER_NAMES.filter((provider) => {
    if (provider === "supabase")
      return !config || config.provider === "supabase";
    if (provider === "local")
      return config && config.provider !== "supabase" && !usesPlatformSecrets();
    return true;
  });
  return providers.map((provider) =>
    getStorageProviderEnvironmentStatus(provider),
  );
}
