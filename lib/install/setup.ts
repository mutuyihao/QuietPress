import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { closeSync, openSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { getApplicationExecutor } from "@/lib/db/application";
import { initializePostgresSchema } from "@/lib/db/postgres";
import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import { initializeSupabase } from "@/scripts/bootstrap-core.mjs";
import {
  getInstallationConfig,
  installationDirectory,
  usesPlatformSecrets,
  type InstallationConfig,
} from "./config";
import { initializeD1Schema } from "@/lib/db/d1/schema";
import { provisionSqlOwner } from "@/lib/auth/owner";

const httpUrl = z
  .string()
  .url()
  .refine((s) => ["https:", "http:"].includes(new URL(s).protocol));
const fields = {
  setupKey: z.string().min(1).max(512),
  siteName: z.string().trim().min(1).max(100),
  siteUrl: httpUrl,
  email: z.string().trim().email().max(254),
  password: z.string().min(12).max(128),
};
export const setupSchema = z.discriminatedUnion("provider", [
  z.object({ ...fields, provider: z.literal("sqlite") }),
  z.object({
    ...fields,
    provider: z.literal("postgres"),
    connectionString: z
      .string()
      .url()
      .refine((s) =>
        ["postgres:", "postgresql:"].includes(new URL(s).protocol),
      ),
  }),
  z.object({
    ...fields,
    provider: z.literal("supabase"),
    url: httpUrl,
    anonKey: z.string().trim().min(1),
    serviceKey: z.string().trim().min(1),
    databaseUrl: z
      .string()
      .url()
      .refine((s) =>
        ["postgres:", "postgresql:"].includes(new URL(s).protocol),
      ),
  }),
  z.object({
    ...fields,
    provider: z.literal("d1"),
    accountId: z
      .string()
      .trim()
      .regex(/^[0-9a-f]{32}$/i),
    databaseId: z.string().trim().uuid(),
    apiToken: z.string().trim().min(1),
  }),
]);
type Setup = z.infer<typeof setupSchema>;
export class SetupFailure extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function verifyOwner(candidate: string) {
  let expected = process.env.QUIETPRESS_SETUP_TOKEN;
  if (!expected && !usesPlatformSecrets()) {
    try {
      expected = (
        await readFile(
          /* turbopackIgnore: true */ join(
            /* turbopackIgnore: true */ installationDirectory(),
            "setup-key",
          ),
          "utf8",
        )
      ).trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const hash = (s: string) => createHash("sha256").update(s).digest();
  if (
    !expected ||
    expected.length < 24 ||
    !timingSafeEqual(hash(candidate), hash(expected))
  ) {
    throw new SetupFailure(
      403,
      "安装密钥不正确或尚未生成，请检查服务器上的安装密钥。",
    );
  }
}

async function provision(input: Setup): Promise<InstallationConfig> {
  const siteUrl = new URL(input.siteUrl).origin;
  const shared = { siteUrl, ipHashSecret: randomBytes(32).toString("hex") };
  if (input.provider !== "supabase") {
    if (input.provider === "sqlite" && usesPlatformSecrets())
      throw new SetupFailure(422, "本地 SQLite 需要持久化磁盘。");
    const config =
      input.provider === "sqlite"
        ? { ...shared, provider: input.provider }
        : input.provider === "postgres"
          ? {
              ...shared,
              provider: input.provider,
              connectionString: input.connectionString,
            }
          : {
              ...shared,
              provider: input.provider,
              accountId: input.accountId,
              databaseId: input.databaseId,
              apiToken: input.apiToken,
            };
    const db = getApplicationExecutor(config);
    if (config.provider === "postgres") await initializePostgresSchema(db);
    else await initializeD1Schema(db);
    const local = !usesPlatformSecrets() && input.provider !== "d1";
    await provisionSqlOwner(
      db,
      input.email,
      input.password,
      local ? "local" : undefined,
    );
    await db.query(
      "UPDATE site_settings SET site_name = ?, base_url = ? WHERE id = 'main'",
      [input.siteName, siteUrl],
    );
    return config;
  }
  const { url, anonKey, serviceKey } = input;
  const authOptions = {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  };
  const service = createClient(url, serviceKey, authOptions);
  const client = createClient(url, anonKey, authOptions);
  let verifiedOwner: string | undefined;

  async function verifyOwnerAccount(sqlOwnerId: string) {
    const owner = await service.auth.admin.getUserById(sqlOwnerId);
    if (
      owner.error ||
      owner.data.user?.id !== sqlOwnerId ||
      owner.data.user.email?.toLowerCase() !== input.email.toLowerCase()
    ) {
      throw new SetupFailure(
        422,
        "请确认 Supabase 服务端 key、数据库连接和管理员邮箱属于同一站点。",
      );
    }
    const login = await client.auth.signInWithPassword({
      email: input.email,
      password: input.password,
    });
    if (login.error || login.data.user?.id !== sqlOwnerId) {
      throw new SetupFailure(
        422,
        "数据库已连接，请核对该站管理员的邮箱和密码。",
      );
    }
    const profile = await client
      .from("admin_profiles")
      .select("user_id")
      .eq("user_id", sqlOwnerId)
      .eq("role", "admin")
      .single();
    if (profile.error || profile.data?.user_id !== sqlOwnerId) {
      throw new SetupFailure(422, "此账号不是所选数据库的站点管理员。");
    }
    verifiedOwner = sqlOwnerId;
  }

  const sqlOwnerId = await initializeSupabase(
    {
      NEXT_PUBLIC_SUPABASE_URL: url,
      SUPABASE_SERVICE_ROLE_KEY: serviceKey,
      POSTGRES_URL_NON_POOLING: input.databaseUrl,
      ADMIN_EMAIL: input.email,
      INITIAL_ADMIN_PASSWORD: input.password,
    },
    "",
    async (existingOwnerId) => {
      if (existingOwnerId) return verifyOwnerAccount(existingOwnerId);
      const { error } = await service.auth.admin.listUsers({
        page: 1,
        perPage: 1,
      });
      if (error)
        throw new SetupFailure(
          422,
          "无法验证 Supabase 服务端 key，请检查项目地址与管理员 API 权限。",
        );
    },
  );
  if (!sqlOwnerId) throw new SetupFailure(422, "数据库未返回站点管理员。");
  if (verifiedOwner !== sqlOwnerId) await verifyOwnerAccount(sqlOwnerId);
  const updated = await client
    .from("site_settings")
    .update({ site_name: input.siteName, base_url: siteUrl })
    .eq("id", "main")
    .select("id")
    .single();
  if (updated.error)
    throw new SetupFailure(422, "站点设置写入失败，请核对数据库权限。");
  return { ...shared, provider: "supabase", url, anonKey, serviceKey };
}

export async function install(input: Setup) {
  if (getInstallationConfig())
    throw new SetupFailure(409, "站点已经完成安装。");
  await verifyOwner(input.setupKey);
  if (usesPlatformSecrets()) {
    const config = await provision(input);
    return {
      mode: "environment" as const,
      configuration: JSON.stringify(config),
    };
  }
  const dir = installationDirectory();
  await mkdir(dir, { mode: 0o700, recursive: true });
  // SQLite's file lock is released by the OS even if the installer is killed.
  const lockPath = join(dir, "install-lock.sqlite");
  closeSync(openSync(/* turbopackIgnore: true */ lockPath, "a", 0o600));
  const sqlite = process.getBuiltinModule(
    "node:sqlite",
  ) as typeof import("node:sqlite");
  const lock: DatabaseSync = new sqlite.DatabaseSync(lockPath);
  try {
    lock.exec("BEGIN IMMEDIATE");
  } catch (error) {
    lock.close();
    if ((error as { errcode?: number }).errcode === 5)
      throw new SetupFailure(409, "已有安装任务正在执行。");
    throw error;
  }
  const temp = join(dir, `config-${randomBytes(12).toString("hex")}.tmp`);
  try {
    if (getInstallationConfig())
      throw new SetupFailure(409, "站点已经完成安装。");
    const config = await provision(input);
    await writeFile(temp, JSON.stringify(config), { flag: "wx", mode: 0o600 });
    await link(temp, join(dir, "installation.json"));
    return { mode: "file" as const };
  } finally {
    try {
      await unlink(temp);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    } finally {
      lock.close();
    }
  }
}
