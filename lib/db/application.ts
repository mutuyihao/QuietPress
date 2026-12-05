import type { InstallationConfig } from "@/lib/install/config";
import { createD1DataClient } from "./d1/client";
import { getD1Executor } from "./d1/transport";
import { createPostgresDataClient, getPostgresExecutor } from "./postgres";
import { observeDataClient, observeExecutor } from "@/lib/observability";

type SqlConfig = Exclude<InstallationConfig, { provider: "supabase" }>;

function getRawApplicationExecutor(config: SqlConfig) {
  return config.provider === "postgres"
    ? getPostgresExecutor(config.connectionString)
    : getD1Executor(config);
}

export function getApplicationExecutor(config: SqlConfig) {
  return observeExecutor(getRawApplicationExecutor(config));
}

export function createSqlDataClient(
  config: SqlConfig,
  access: "public" | "admin" | "service",
  actorId?: string,
) {
  // Repository calls are observed once at the DataClient boundary. Raw executor
  // callers (owner sessions, migrations) are observed separately above.
  const db = getRawApplicationExecutor(config);
  return observeDataClient(
    config.provider === "postgres"
      ? createPostgresDataClient(db, access, actorId)
      : createD1DataClient(db, access, actorId),
  );
}
