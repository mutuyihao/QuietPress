import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { getSupabaseAnonKey, getSupabaseUrl } from "@/lib/env";

import { getInstallationConfig } from "@/lib/install/config";
import { createSqlDataClient } from "./application";
import type { DataClient } from "./data-client";
import { observeDataClient } from "@/lib/observability";

export function createPublicDataClient(): DataClient {
  const config = getInstallationConfig();
  if (config && config.provider !== "supabase")
    return createSqlDataClient(config, "public");
  return observeDataClient(
    createSupabaseClient(getSupabaseUrl(), getSupabaseAnonKey(), {
      auth: {
        autoRefreshToken: false,
        detectSessionInUrl: false,
        persistSession: false,
      },
    }),
  );
}
