import { existsSync } from "node:fs";
import {
  getInstallationConfig,
  isReadOnlyPreview,
  installationDirectory,
  usesPlatformSecrets,
} from "@/lib/install/config";
import { getD1Executor } from "@/lib/db/d1/transport";
import { initializeD1Schema } from "@/lib/db/d1/schema";
import {
  getPostgresExecutor,
  initializePostgresSchema,
} from "@/lib/db/postgres";
import { initializeSupabase } from "./bootstrap-core.mjs";

async function migrate() {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  if (existsSync(".env")) process.loadEnvFile(".env");
  const config = getInstallationConfig();
  if (isReadOnlyPreview(config)) throw new Error("只读 Preview 无法执行迁移。");
  const target =
    process.argv[2] ||
    config?.provider ||
    (process.env.QUIETPRESS_DATABASE_URL ? "postgres" : "sqlite");
  if (
    process.argv.length > 3 ||
    !["sqlite", "d1", "postgres", "supabase"].includes(target)
  )
    throw new Error("用法：pnpm db:migrate [sqlite|postgres|d1|supabase]");
  if (config && config.provider !== target)
    throw new Error("目标数据库与当前安装不一致，请在独立目录中迁移新站点。");
  if (target === "sqlite") {
    if (usesPlatformSecrets()) throw new Error("SQLite 需要持久化磁盘。");
    const db = getD1Executor({ provider: "sqlite", ipHashSecret: "" });
    await initializeD1Schema(db);
    console.log("SQLite 迁移已完成。数据目录为", installationDirectory());
  } else if (target === "postgres") {
    const url =
      config?.provider === "postgres"
        ? config.connectionString
        : process.env.QUIETPRESS_DATABASE_URL;
    if (!url)
      throw new Error(
        "请设置 QUIETPRESS_DATABASE_URL 或先通过向导保存 PostgreSQL 连接。",
      );
    const db = getPostgresExecutor(url);
    try {
      await initializePostgresSchema(db);
    } finally {
      await db.close();
    }
    console.log("PostgreSQL 的 quietpress schema 已就绪。");
  } else if (target === "d1") {
    if (config?.provider !== "d1")
      throw new Error("请先通过向导连接 D1，或设置 QUIETPRESS_INSTALLATION。");
    await initializeD1Schema(getD1Executor(config));
    console.log("Cloudflare D1 迁移已完成。");
  } else {
    if (!process.env.POSTGRES_URL_NON_POOLING)
      throw new Error("Supabase 迁移需要临时提供 POSTGRES_URL_NON_POOLING。");
    await initializeSupabase(
      config?.provider === "supabase"
        ? {
            ...process.env,
            NEXT_PUBLIC_SUPABASE_URL: config.url,
            SUPABASE_SERVICE_ROLE_KEY: config.serviceKey,
          }
        : process.env,
    );
    console.log("Supabase 迁移已完成。");
  }
}
migrate().catch((error) => {
  // Database connection failures can contain the DSN. Only repeat our actionable input errors.
  const detail =
    error instanceof Error &&
    /^(用法|请设置|请先通过|目标数据库|只读 Preview|SQLite 需要|Supabase 迁移需要)/.test(
      error.message,
    )
      ? error.message
      : "迁移失败，请检查目标数据库、账号权限以及已应用的迁移记录。";
  console.error(detail);
  process.exitCode = 1;
});
