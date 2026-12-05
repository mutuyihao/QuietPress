import type { DataClient } from "@/lib/db/data-client";
import type { D1Executor } from "./transport";
import { D1Query, failed } from "./query";
import { executeD1Rpc } from "./rpc";
import type { D1Access } from "./projection";

export function createD1DataClient(
  db: D1Executor,
  access: D1Access,
  userId?: string,
): DataClient {
  // The application uses the repository's existing PostgREST call shapes.
  // D1Query accepts only the identifiers, embeddings and operations in our catalog.
  return {
    from: (table: string) => new D1Query(db, table, access),
    rpc: async (name: string, args: Record<string, unknown> = {}) => {
      try {
        return {
          data: await executeD1Rpc(db, access, userId, name, args),
          error: null,
        };
      } catch (error) {
        return failed(error);
      }
    },
  } as unknown as DataClient;
}
