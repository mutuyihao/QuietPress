import { initializeSupabase, requireEnv } from "./bootstrap-core.mjs";

async function main(args) {
  const explicitApply = args.length === 1 && args[0] === "--apply";
  const baselineThrough =
    args.length === 2 && args[0] === "--baseline-through" ? args[1] : null;
  if (args.length && !explicitApply && !baselineThrough) {
    throw new Error(
      "Usage: bootstrap-vercel.mjs [--apply | --baseline-through <last-applied-filename>]",
    );
  }
  if (!args.length) {
    if (
      process.env.VERCEL !== "1" ||
      process.env.VERCEL_ENV !== "production" ||
      process.env.SKIP_SUPABASE_BOOTSTRAP === "1" ||
      process.env.QUIETPRESS_INSTALLATION ||
      !(
        process.env.NEXT_PUBLIC_SUPABASE_URL ||
        process.env.POSTGRES_URL_NON_POOLING ||
        process.env.SUPABASE_SECRET_KEY ||
        process.env.SUPABASE_SERVICE_ROLE_KEY
      )
    ) {
      console.log(
        "[bootstrap] Automatic database setup skipped for this build.",
      );
      return;
    }
    requireEnv("IP_HASH_SECRET");
    requireEnv("NEXT_PUBLIC_SUPABASE_URL");
    if (!process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)
      requireEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY");
    if (!process.env.SUPABASE_SECRET_KEY)
      requireEnv("SUPABASE_SERVICE_ROLE_KEY");
  }

  await initializeSupabase(process.env, baselineThrough || "");
}

main(process.argv.slice(2)).catch((error) => {
  console.error(
    "[bootstrap] Failed:",
    error instanceof Error ? error.message : String(error),
  );
  process.exitCode = 1;
});
