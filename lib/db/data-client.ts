import type { SupabaseClient } from "@supabase/supabase-js";

// Both database adapters implement the query and RPC operations used by QuietPress.
export type DataClient = Pick<SupabaseClient, "from" | "rpc">;
