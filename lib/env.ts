import { getInstallationConfig } from "@/lib/install/config";

export function getSupabaseUrl(): string {
  const config = getInstallationConfig();
  if (config?.provider === "supabase") return config.url;
  const value = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!value) {
    throw new Error(
      "Missing required environment variable: NEXT_PUBLIC_SUPABASE_URL",
    );
  }
  return value;
}

export function getSupabaseAnonKey(): string {
  const config = getInstallationConfig();
  if (config?.provider === "supabase") return config.anonKey;
  const value =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!value) {
    throw new Error(
      "Missing required environment variable: NEXT_PUBLIC_SUPABASE_ANON_KEY or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    );
  }
  return value;
}

export function getSupabaseServiceRoleKey(): string {
  const config = getInstallationConfig();
  if (config?.provider === "supabase" && config.serviceKey)
    return config.serviceKey;
  const value =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (!value) {
    throw new Error(
      "Missing required environment variable: SUPABASE_SERVICE_ROLE_KEY or SUPABASE_SECRET_KEY",
    );
  }
  return value;
}

export function getIpHashSecret(): string {
  const value =
    getInstallationConfig()?.ipHashSecret || process.env.IP_HASH_SECRET;
  if (value) return value;

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "Missing required environment variable: IP_HASH_SECRET. Generate one with `openssl rand -hex 32`.",
    );
  }

  return "quietpress-development-ip-hash-secret";
}

export function getDefaultSiteUrl(): string {
  const vercelDomain =
    (process.env.VERCEL_ENV === "production" &&
      process.env.VERCEL_PROJECT_PRODUCTION_URL) ||
    process.env.VERCEL_URL;
  return normalizeSiteUrl(
    getInstallationConfig()?.siteUrl ||
      process.env.NEXT_PUBLIC_SITE_URL ||
      (vercelDomain ? `https://${vercelDomain}` : "http://localhost:3000"),
  );
}

export function normalizeSiteUrl(url: string): string {
  return url.replace(/\/+$/, "");
}
