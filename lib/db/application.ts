import type { InstallationConfig } from "@/lib/install/config";
import { createD1DataClient } from "./d1/client";
import { getD1Executor } from "./d1/transport";
import { createPostgresDataClient, getPostgresExecutor } from "./postgres";

type SqlConfig = Exclude<InstallationConfig, { provider: "supabase" }>;

export function getApplicationExecutor(config: SqlConfig) {
  return config.provider === "postgres"
    ? getPostgresExecutor(config.connectionString)
    : getD1Executor(config);
}

export function createSqlDataClient(
  config: SqlConfig,
  access: "public" | "admin" | "service",
  actorId?: string,
) {
  const db = getApplicationExecutor(config);
  return config.provider === "postgres"
    ? createPostgresDataClient(db, access, actorId)
    : createD1DataClient(db, access, actorId);
}
