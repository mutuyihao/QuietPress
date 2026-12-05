import { localExecutor } from "./local";
import type { D1Config, InstallationConfig } from "@/lib/install/config";

export interface D1Statement {
  sql: string;
  params?: unknown[];
}
export interface D1Executor {
  query(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
  batch(statements: D1Statement[]): Promise<Record<string, unknown>[][]>;
}
interface D1Response {
  success: boolean;
  errors?: { code?: number; message?: string }[];
  result?: {
    success: boolean;
    results?: Record<string, unknown>[];
    error?: string;
  }[];
}

export function getD1Executor(
  config: D1Config | Extract<InstallationConfig, { provider: "sqlite" }>,
): D1Executor {
  if (config.provider === "sqlite") return localExecutor();
  const { apiToken } = config;
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/d1/database/${config.databaseId}/query`;
  async function execute(
    body: D1Statement | { batch: D1Statement[] },
    expected: number,
  ) {
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45_000),
    });
    const data: D1Response = await response.json();
    if (!response.ok || !data.success || data.result?.length !== expected) {
      // Query text, parameters and credentials must not enter logs or API responses.
      throw new Error(
        `D1 request failed (HTTP ${response.status}, code ${data.errors?.[0]?.code ?? "unknown"})`,
      );
    }
    return data.result.map((result) => {
      if (!result.success) throw new Error("D1 statement failed");
      return result.results ?? [];
    });
  }
  return {
    async query(sql, params = []) {
      return (await execute({ sql, params }, 1))[0];
    },
    async batch(statements) {
      return statements.length
        ? execute({ batch: statements }, statements.length)
        : [];
    },
  };
}
