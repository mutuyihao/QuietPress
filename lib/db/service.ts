import { createSupabaseServiceClient } from "@/lib/supabase/service-sdk";

import { getInstallationConfig } from "@/lib/install/config";
import { createSqlDataClient } from "./application";
import type { DataClient } from "./data-client";
import { observeDataClient } from "@/lib/observability";

export function createServiceDataClient(actorId?: string): DataClient {
  const config = getInstallationConfig();
  if (config && config.provider !== "supabase")
    return createSqlDataClient(config, "service", actorId);
  const client = createSupabaseServiceClient();
  if (!actorId) return observeDataClient(client);
  return observeDataClient({
    from: client.from.bind(client),
    rpc: (name, args, options) => {
      if (name === "import_quietpress_export_v1") {
        // The MCP bearer principal is separate from the Supabase service-role JWT.
        return client.rpc(
          "import_quietpress_export_v1_as_admin",
          { ...args, actor_id: actorId },
          options,
        );
      }
      return client.rpc(name, args, options);
    },
  } satisfies DataClient);
}
