import {
  initializeSupabase,
  inspectSupabaseMigrations,
  upgradeSupabase,
  requireEnv,
} from "./bootstrap-core.mjs";

async function main(args) {
  const explicitApply = args.length === 1 && args[0] === "--apply";
  const mode =
    args.length === 1 && ["--upgrade", "--status", "--check"].includes(args[0])
      ? args[0]
      : null;
  const baselineThrough =
    args.length === 2 && args[0] === "--baseline-through" ? args[1] : null;
  if (args.length && !explicitApply && !baselineThrough && !mode) {
    throw new Error(
      "Usage: bootstrap-vercel.mjs [--apply | --upgrade | --status | --check | --baseline-through <last-applied-filename>]",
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

  if (mode === "--status" || mode === "--check") {
    const status = await inspectSupabaseMigrations(process.env);
    console.log(JSON.stringify(status, null, 2));
    if (mode === "--check" && status.state !== "current") process.exitCode = 2;
  } else if (mode === "--upgrade") {
    console.log(JSON.stringify(await upgradeSupabase(process.env), null, 2));
  } else await initializeSupabase(process.env, baselineThrough || "");
}

main(process.argv.slice(2)).catch((error) => {
  const message =
    error instanceof Error &&
    /^(Usage:|Missing required environment variable:|Another QuietPress|Migration |Unknown migration|Unknown recorded migration|Cannot baseline|Cannot upgrade|Existing QuietPress|ADMIN_EMAIL |Set INITIAL_ADMIN_PASSWORD)/.test(
      error.message,
    )
      ? error.message
      : "Database setup or inspection failed. Check the selected target, permissions and migration history.";
  console.error("[bootstrap] Failed:", message);
  process.exitCode = 1;
});
