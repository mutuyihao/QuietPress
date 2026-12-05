import { createBrowserClient } from "@supabase/ssr";

export function createClient() {
  // Runtime-installed sites authenticate via the server routes; legacy
  // browser integrations can still use build-time public Supabase credentials.
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key)
    throw new Error("Browser Supabase credentials are unavailable.");
  return createBrowserClient(url, key);
}
