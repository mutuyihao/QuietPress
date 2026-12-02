import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";

const shared = {
  ipHashSecret: z.string().min(1),
  siteUrl: z.string().url().optional(),
};
export const installationSchema = z.discriminatedUnion("provider", [
  z.object({ ...shared, provider: z.literal("sqlite") }),
  z.object({
    ...shared,
    provider: z.literal("postgres"),
    connectionString: z
      .string()
      .url()
      .refine((s) =>
        ["postgres:", "postgresql:"].includes(new URL(s).protocol),
      ),
  }),
  z.object({
    ...shared,
    provider: z.literal("supabase"),
    url: z.string().url(),
    anonKey: z.string().min(1),
    serviceKey: z.string().min(1),
  }),
  z.object({
    ...shared,
    provider: z.literal("d1"),
    accountId: z.string().regex(/^[a-f0-9]{32}$/i),
    databaseId: z.string().uuid(),
    apiToken: z.string().min(1),
  }),
]);
export type InstallationConfig = z.infer<typeof installationSchema>;
export type D1Config = Extract<InstallationConfig, { provider: "d1" }>;

type ReadOnlyPreview = Omit<
  Extract<InstallationConfig, { provider: "supabase" }>,
  "serviceKey"
> & {
  access: "read-only";
  serviceKey?: never;
};
type RuntimeConfig = InstallationConfig | ReadOnlyPreview;
export function isReadOnlyPreview(
  config: RuntimeConfig | null,
): config is ReadOnlyPreview {
  return !!config && "access" in config && config.access === "read-only";
}

export function installationDirectory() {
  const custom = process.env.QUIETPRESS_DATA_DIR;
  return custom
    ? resolve(/* turbopackIgnore: true */ custom)
    : join(/* turbopackIgnore: true */ process.cwd(), ".quietpress");
}
export function usesPlatformSecrets() {
  return (
    process.env.VERCEL === "1" ||
    process.env.QUIETPRESS_CONFIG_STORE === "environment"
  );
}

function parseConfig(json: string) {
  try {
    const config = installationSchema.parse(JSON.parse(json));
    if (config.provider === "sqlite" && usesPlatformSecrets())
      throw new Error("SQLite needs persistent storage");
    return config;
  } catch {
    throw new Error(
      "QuietPress 安装配置无效，请检查配置文件或 QUIETPRESS_INSTALLATION。",
    );
  }
}

// Leave an incomplete existing deployment closed rather than offering to reinstall it.
export function getInstallationConfig(): RuntimeConfig | null {
  const env = process.env;
  if (env.QUIETPRESS_INSTALLATION)
    return parseConfig(env.QUIETPRESS_INSTALLATION);
  const url = env["NEXT_PUBLIC_SUPABASE_URL"];
  const anonKey =
    env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] ||
    env["NEXT_PUBLIC_SUPABASE_ANON_KEY"];
  const serviceKey = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  if (url || anonKey || serviceKey) {
    // A Vercel Preview can deliberately use only the public Supabase credentials.
    if (
      env.VERCEL === "1" &&
      env.VERCEL_ENV === "preview" &&
      url &&
      anonKey &&
      !serviceKey &&
      env.IP_HASH_SECRET
    ) {
      return {
        provider: "supabase",
        access: "read-only",
        url,
        anonKey,
        ipHashSecret: env.IP_HASH_SECRET,
        siteUrl: env["NEXT_PUBLIC_SITE_URL"],
      };
    }
    if (!url || !anonKey || !serviceKey)
      throw new Error(
        "已有 Supabase 配置不完整，请检查项目地址、公开 key 与服务端 key。",
      );
    const ipHashSecret =
      env.IP_HASH_SECRET ||
      (env.NODE_ENV !== "production"
        ? "quietpress-development-ip-hash-secret"
        : "");
    if (!ipHashSecret)
      throw new Error("Missing required environment variable: IP_HASH_SECRET");
    return {
      provider: "supabase",
      url,
      anonKey,
      serviceKey,
      ipHashSecret,
      siteUrl: env["NEXT_PUBLIC_SITE_URL"],
    };
  }
  if (usesPlatformSecrets()) return null;
  try {
    return parseConfig(
      readFileSync(
        /* turbopackIgnore: true */ join(
          /* turbopackIgnore: true */ installationDirectory(),
          "installation.json",
        ),
        "utf8",
      ),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
