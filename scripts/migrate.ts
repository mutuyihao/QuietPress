import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SQLInputValue } from "node:sqlite";
import {
  getInstallationConfig,
  isReadOnlyPreview,
  installationDirectory,
  usesPlatformSecrets,
} from "@/lib/install/config";
import { getD1Executor, type D1Executor } from "@/lib/db/d1/transport";
import { d1SchemaStatements, initializeD1Schema } from "@/lib/db/d1/schema";
import {
  getPostgresExecutor,
  initializePostgresSchema,
  postgresSchemaStatements,
} from "@/lib/db/postgres";
import { inspectApplicationSchema } from "@/lib/db/schema-migrations";
import {
  initializeSupabase,
  inspectSupabaseMigrations,
  upgradeSupabase,
} from "./bootstrap-core.mjs";

type Mode = "upgrade" | "initialize" | "status" | "check";
const providers = ["sqlite", "postgres", "d1", "supabase"] as const;
type Provider = (typeof providers)[number];

function argumentsFor(values: string[]) {
  let provider: Provider | undefined;
  let mode: Mode = "upgrade";
  let chosenMode = false;
  for (const value of values) {
    if (providers.includes(value as Provider) && !provider)
      provider = value as Provider;
    else if (
      ["--initialize", "--status", "--check"].includes(value) &&
      !chosenMode
    ) {
      mode = value.slice(2) as Mode;
      chosenMode = true;
    } else
      throw new Error(
        "用法：pnpm db:migrate [sqlite|postgres|d1|supabase] [--status|--check|--initialize]",
      );
  }
  return { provider, mode };
}

function report<T extends { state: string }>(status: T, mode: Mode) {
  console.log(JSON.stringify({ ...status, mode }, null, 2));
  if (mode === "check" && status.state !== "current") process.exitCode = 2;
}

function requireExisting(status: { state: string }) {
  if (status.state === "empty" || status.state === "untracked")
    throw new Error(
      "目标不是有迁移账本的既有站点，升级已停止。新建或已核实的旧无账本站点请显式使用 --initialize。",
    );
}

function readOnlySqlite(path: string) {
  const { DatabaseSync } = process.getBuiltinModule(
    "node:sqlite",
  ) as typeof import("node:sqlite");
  const sqlite = new DatabaseSync(path, { readOnly: true });
  const query = (sql: string, params: unknown[] = []) =>
    sqlite.prepare(sql).all(...(params as SQLInputValue[]));
  const db: D1Executor = {
    query: async (sql, params) => query(sql, params),
    // Inspection batches contain only SELECTs. Do not use localExecutor: it
    // creates files, enables WAL and takes an IMMEDIATE write transaction.
    batch: async (statements) =>
      statements.map(({ sql, params }) => query(sql, params)),
  };
  return { db, close: () => sqlite.close() };
}

async function migrate() {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  if (existsSync(".env")) process.loadEnvFile(".env");
  const { provider, mode } = argumentsFor(process.argv.slice(2));
  const config = getInstallationConfig();
  if (isReadOnlyPreview(config))
    throw new Error("只读 Preview 无法执行数据库管理命令。");
  const target = provider ?? config?.provider;
  if (!target)
    throw new Error(
      "未找到安装配置，请明确数据库类型。新建库必须显式使用 --initialize。",
    );
  if (config && config.provider !== target)
    throw new Error("目标数据库与当前安装不一致，请在独立目录中操作其他站点。");
  const checking = mode === "status" || mode === "check";

  if (target === "sqlite") {
    if (usesPlatformSecrets()) throw new Error("SQLite 需要持久化磁盘。");
    const databasePath = resolve(
      join(installationDirectory(), "quietpress.sqlite"),
    );
    if (!existsSync(databasePath)) {
      if (checking) {
        report(
          {
            provider: target,
            databasePath,
            state: "missing",
            checksumValidation: "not-recorded",
          },
          mode,
        );
        return;
      }
      if (mode !== "initialize")
        throw new Error(
          "SQLite 数据库文件不存在，未创建任何数据库。新建库请显式使用 --initialize。",
        );
    } else {
      const reader = readOnlySqlite(databasePath);
      try {
        const status = await inspectApplicationSchema(
          reader.db,
          "sqlite",
          d1SchemaStatements(),
        );
        if (checking) {
          report({ provider: target, databasePath, ...status }, mode);
          return;
        }
        if (mode !== "initialize") requireExisting(status);
      } finally {
        reader.close();
      }
    }
    const db = getD1Executor({ provider: "sqlite", ipHashSecret: "" });
    await initializeD1Schema(db);
    report(
      {
        provider: target,
        databasePath,
        ...(await inspectApplicationSchema(db, "sqlite", d1SchemaStatements())),
      },
      mode,
    );
    return;
  }

  if (target === "postgres") {
    const connection =
      config?.provider === "postgres"
        ? config.connectionString
        : process.env.QUIETPRESS_DATABASE_URL;
    if (!connection)
      throw new Error(
        "请设置 QUIETPRESS_DATABASE_URL 或先通过向导保存 PostgreSQL 连接。",
      );
    const db = getPostgresExecutor(connection);
    try {
      const status = await inspectApplicationSchema(
        db,
        "postgres",
        postgresSchemaStatements(),
      );
      if (checking) {
        report({ provider: target, ...status }, mode);
        return;
      }
      if (mode !== "initialize") requireExisting(status);
      await initializePostgresSchema(db);
      report(
        {
          provider: target,
          ...(await inspectApplicationSchema(
            db,
            "postgres",
            postgresSchemaStatements(),
          )),
        },
        mode,
      );
    } finally {
      await db.close();
    }
    return;
  }

  if (target === "d1") {
    if (config?.provider !== "d1")
      throw new Error("请先通过向导连接 D1，或设置 QUIETPRESS_INSTALLATION。");
    const db = getD1Executor(config);
    const status = await inspectApplicationSchema(
      db,
      "sqlite",
      d1SchemaStatements(),
    );
    if (checking) {
      report({ provider: target, ...status }, mode);
      return;
    }
    if (mode !== "initialize") requireExisting(status);
    await initializeD1Schema(db);
    report(
      {
        provider: target,
        ...(await inspectApplicationSchema(db, "sqlite", d1SchemaStatements())),
      },
      mode,
    );
    return;
  }

  if (!process.env.POSTGRES_URL_NON_POOLING)
    throw new Error("Supabase 迁移需要临时提供 POSTGRES_URL_NON_POOLING。");
  const env =
    config?.provider === "supabase"
      ? {
          ...process.env,
          NEXT_PUBLIC_SUPABASE_URL: config.url,
          SUPABASE_SERVICE_ROLE_KEY: config.serviceKey,
        }
      : process.env;
  const verifyTarget =
    config?.provider === "supabase"
      ? async (ownerId: string | null) => {
          if (!ownerId) return;
          const { createClient } = await import("@supabase/supabase-js");
          const client = createClient(config.url, config.serviceKey, {
            auth: { autoRefreshToken: false, persistSession: false },
          });
          const { data, error } = await client.auth.admin.getUserById(ownerId);
          if (error || data.user?.id !== ownerId)
            throw new Error(
              "目标数据库与已保存的 Supabase 项目不匹配，操作已停止。",
            );
        }
      : undefined;
  if (checking)
    report(await inspectSupabaseMigrations(env, verifyTarget), mode);
  else if (mode === "initialize") {
    await initializeSupabase(env, "", verifyTarget);
    report(await inspectSupabaseMigrations(env, verifyTarget), mode);
  } else report(await upgradeSupabase(env, verifyTarget), mode);
}

migrate().catch((error) => {
  // Connection errors may include credentials or the DSN. Print only known
  // actionable messages; isolated migration tests retain full diagnostics.
  const message =
    error instanceof Error &&
    /^(用法|请设置|请先通过|目标|只读 Preview|SQLite |Supabase |未找到|数据库|Migration |Unknown recorded migration|Cannot upgrade|Existing QuietPress)/.test(
      error.message,
    )
      ? error.message
      : "迁移检查或升级失败，请检查目标数据库、账号权限以及已应用的迁移记录。";
  console.error(message);
  process.exitCode = 1;
});
