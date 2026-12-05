import { getInstallationConfig, isReadOnlyPreview } from "@/lib/install/config";
import { apiOk, withApiRoute } from "@/lib/api-response";
import {
  getStorageProviderEnvironmentStatus,
  normalizeStorageProvider,
} from "@/lib/storage";
import { createPublicDataClient } from "@/lib/db/public";
import { createServiceDataClient } from "@/lib/db/service";
import packageJson from "@/package.json";

interface HealthCheck {
  status: "ok" | "error" | "not_configured";
  latency_ms?: number;
  missingEnv?: string[];
}

export const GET = withApiRoute("health.GET", async (request: Request) => {
  const checks: Record<string, HealthCheck> = {};
  const { searchParams } = new URL(request.url);

  const config = getInstallationConfig();
  if (!config)
    return apiOk(
      { status: "setup_required", checks: {}, version: packageJson.version },
      { headers: { "Cache-Control": "no-store" } },
    );
  const readOnly = isReadOnlyPreview(config);
  let selected: unknown;
  const dbStart = Date.now();
  try {
    const supabase = readOnly
      ? createPublicDataClient()
      : createServiceDataClient();
    const { data, error } = await supabase
      .from("site_settings")
      .select(readOnly ? "id" : "storage_provider")
      .eq("id", "main")
      .single();
    if (data && "storage_provider" in data) selected = data.storage_provider;
    checks.db = {
      status: error ? "error" : "ok",
      latency_ms: Date.now() - dbStart,
    };
  } catch {
    checks.db = { status: "error", latency_ms: Date.now() - dbStart };
  }

  if (readOnly) {
    const healthy = checks.db.status === "ok";
    return apiOk(
      {
        status: healthy ? "healthy" : "degraded",
        database: config.provider,
        access: config.access,
        checks,
        commit: process.env.VERCEL_GIT_COMMIT_SHA || null,
        version: packageJson.version,
        timestamp: new Date().toISOString(),
      },
      { status: healthy ? 200 : 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  const storageProvider = normalizeStorageProvider(
    selected ||
      process.env.STORAGE_PROVIDER ||
      (config.provider === "supabase"
        ? "supabase"
        : config.provider === "sqlite"
          ? "local"
          : "r2"),
  );
  const storageStatus = getStorageProviderEnvironmentStatus(storageProvider);
  checks.storage = {
    status: storageStatus.configured
      ? "ok"
      : config.provider !== "supabase"
        ? "not_configured"
        : "error",
    missingEnv: storageStatus.missingEnv,
  };

  checks.auth = { status: "ok" };

  if (searchParams.get("deep") === "1") {
    const rateLimitStart = Date.now();
    try {
      const service = createServiceDataClient();
      const { error } = await service.rpc("check_rate_limit", {
        rate_key: `health:${Date.now()}`,
        window_seconds: 60,
        max_requests: 30,
      });
      checks.rateLimit = {
        status: error ? "error" : "ok",
        latency_ms: Date.now() - rateLimitStart,
      };
    } catch {
      checks.rateLimit = {
        status: "error",
        latency_ms: Date.now() - rateLimitStart,
      };
    }
  }

  const allOk = Object.values(checks).every((c) => c.status !== "error");
  const commit =
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA ||
    null;

  return apiOk(
    {
      status: allOk ? "healthy" : "degraded",
      database: config.provider,
      storage: storageProvider,
      timestamp: new Date().toISOString(),
      version: packageJson.version,
      commit,
      region: process.env.VERCEL_REGION || process.env.AWS_REGION || null,
      checks,
    },
    { status: allOk ? 200 : 503 },
  );
});
