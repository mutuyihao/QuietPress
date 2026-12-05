import { migrateApplicationSchema } from "../schema-migrations";
import postgres from "postgres";
import type { DataClient } from "@/lib/db/data-client";
import { D1Query, failed } from "@/lib/db/d1/query";
import type { D1Access } from "@/lib/db/d1/projection";
import { executeD1Rpc } from "@/lib/db/d1/rpc";
import { commonSchema } from "@/lib/db/d1/schema";
import { dialects } from "@/lib/db/d1/dialect";
import type { D1Executor, D1Statement } from "@/lib/db/d1/transport";

function postgresStatement(sql: string, count: number) {
  // Only the SQL templates are translated. User values stay in separate protocol parameters.
  let index = 0;
  const result = sql.replace(
    /'(?:''|[^'])*'|"(?:""|[^"])*"|\$\$[\s\S]*?\$\$|\?/g,
    (token) => (token === "?" ? `$${++index}` : token),
  );
  if (index !== count) throw new Error("PostgreSQL parameter count mismatch");
  return result;
}

interface PostgresExecutor extends D1Executor {
  close(): Promise<void>;
}
const connections = new Map<string, PostgresExecutor>();

export function getPostgresExecutor(
  connectionString: string,
): PostgresExecutor {
  const existing = connections.get(connectionString);
  if (existing) return existing;
  const sql = postgres(connectionString, {
    max: 5,
    idle_timeout: 20,
    connect_timeout: 10,
    prepare: false,
    onnotice: () => {},
    types: {
      // Queries expose JS numbers for counts and epoch milliseconds, as on D1.
      int8: { to: 20, from: [20], serialize: String, parse: Number },
    },
  });
  const batch = async (statements: D1Statement[]) => {
    if (!statements.length) return [];
    return sql.begin(async (tx) => {
      // SET LOCAL also works with transaction poolers. All unqualified application
      // objects resolve to QuietPress, irrespective of the connection URL options.
      await tx.unsafe("SET LOCAL search_path = quietpress, pg_catalog");
      const rows: Record<string, unknown>[][] = [];
      for (const { sql: template, params = [] } of statements) {
        const values = params.map((value) => {
          if (
            value == null ||
            typeof value === "string" ||
            typeof value === "number" ||
            typeof value === "boolean"
          )
            return value ?? null;
          throw new Error("Unsupported PostgreSQL parameter");
        });
        rows.push(
          await tx.unsafe(postgresStatement(template, values.length), values),
        );
      }
      return rows;
    });
  };
  const client: PostgresExecutor = {
    batch,
    query: async (template, params) =>
      (await batch([{ sql: template, params }]))[0],
    async close() {
      connections.delete(connectionString);
      await sql.end({ timeout: 5 });
    },
  };
  connections.set(connectionString, client);
  return client;
}

export function postgresSchemaStatements(): string[] {
  const timestamp = dialects.postgres.utcNow;
  return [
    ...commonSchema("postgres"),
    `CREATE OR REPLACE FUNCTION quietpress.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN NEW.updated_at := ${timestamp}; RETURN NEW; END $$`,
    ...[
      "posts",
      "site_settings",
      "newsletter_subscribers",
      "mcp_oauth_clients",
    ].flatMap((table) => [
      `DROP TRIGGER IF EXISTS touch_updated_at ON "${table}"`,
      `CREATE TRIGGER touch_updated_at BEFORE UPDATE ON "${table}" FOR EACH ROW
       WHEN (NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at ${table === "posts" ? "AND (to_jsonb(NEW) - 'views_count') IS DISTINCT FROM (to_jsonb(OLD) - 'views_count')" : ""})
       EXECUTE FUNCTION quietpress.touch_updated_at()`,
    ]),
    `CREATE OR REPLACE FUNCTION quietpress.trim_revisions() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN DELETE FROM quietpress.post_revisions WHERE id IN
      (SELECT id FROM quietpress.post_revisions WHERE post_id = NEW.post_id ORDER BY created_at DESC,id DESC OFFSET 50);
      RETURN NEW; END $$`,
    "DROP TRIGGER IF EXISTS revisions_retain ON post_revisions",
    "CREATE TRIGGER revisions_retain AFTER INSERT ON post_revisions FOR EACH ROW EXECUTE FUNCTION quietpress.trim_revisions()",
    "INSERT INTO site_settings(id) VALUES ('main') ON CONFLICT(id) DO NOTHING",
  ];
}

export async function initializePostgresSchema(db: D1Executor) {
  await migrateApplicationSchema(db, "postgres", postgresSchemaStatements());
}

export function createPostgresDataClient(
  db: D1Executor,
  access: D1Access,
  userId?: string,
): DataClient {
  return {
    from: (table: string) => new D1Query(db, table, access, "postgres"),
    rpc: async (name: string, args: Record<string, unknown> = {}) => {
      try {
        return {
          data: await executeD1Rpc(db, access, userId, name, args, "postgres"),
          error: null,
        };
      } catch (error) {
        return failed(error);
      }
    },
  } as unknown as DataClient;
}
