import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";

const migrationsDir = new URL("../supabase/migrations/", import.meta.url);
const releaseLockId = 2026060706; // Shared with releases using the original runner.

function requireEnv(key) {
  const value = process.env[key]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${key}`);
  return value;
}

async function readMigrations() {
  const files = (await readdir(migrationsDir))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  if (!files.length) throw new Error("No SQL migrations found.");
  return Promise.all(
    files.map(async (name) => {
      const source = await readFile(new URL(name, migrationsDir), "utf8");
      const checksum = createHash("sha256").update(source).digest("hex");
      return { name, source, checksum };
    }),
  );
}

async function takeReleaseLock(tx) {
  await tx`set local lock_timeout = '15s'`;
  await tx`set local statement_timeout = '120s'`;
  const [{ locked }] =
    await tx`select pg_try_advisory_xact_lock(${releaseLockId}) as locked`;
  if (!locked) {
    throw new Error(
      "Another QuietPress release is running. Retry after it finishes.",
    );
  }
}

async function runMigrations(tx, migrations, baselineThrough) {
  await takeReleaseLock(tx);
  const [{ hasPosts }] =
    await tx`select to_regclass('public.posts') is not null as "hasPosts"`;

  await tx`
    create table if not exists public.quietpress_migrations (
      name text primary key,
      checksum text not null,
      applied_at timestamptz not null default now()
    )
  `;
  await tx`alter table public.quietpress_migrations enable row level security`;
  await tx`revoke all on public.quietpress_migrations from public, anon, authenticated`;

  const recorded = new Map(
    (await tx`select name, checksum from public.quietpress_migrations`).map(
      (row) => [row.name, row.checksum],
    ),
  );
  if (baselineThrough && !hasPosts) {
    throw new Error(
      "Cannot baseline an empty database. Use --apply to initialize it.",
    );
  }
  if (hasPosts && !recorded.size && !baselineThrough) {
    throw new Error(
      "Existing QuietPress schema without migration history. Verify the SQL files already applied, then register them with --baseline-through <last-applied-filename>.",
    );
  }

  for (const { name, source, checksum } of migrations) {
    if (baselineThrough && name > baselineThrough) break;
    if (recorded.has(name)) {
      if (recorded.get(name) !== checksum) {
        throw new Error(
          `Migration ${name} was already applied with a different checksum.`,
        );
      }
      continue;
    }

    if (!baselineThrough) await tx.unsafe(source);
    await tx`insert into public.quietpress_migrations (name, checksum) values (${name}, ${checksum})`;
    console.log(
      `[bootstrap] ${baselineThrough ? "Registered" : "Applied"} ${name}.`,
    );
  }
}

async function ensureInitialAdmin(tx) {
  await takeReleaseLock(tx);
  const [existing] =
    await tx`select user_id from public.admin_profiles limit 1`;
  if (existing) return;

  const email = requireEnv("ADMIN_EMAIL").toLowerCase();
  // app_metadata is controlled by Supabase Admin. This marker lets retries finish
  // a previously interrupted installation without adopting an unrelated account.
  const [account] = await tx`
    select id, raw_app_meta_data->>'quietpress_bootstrap' as marker
    from auth.users where lower(email) = ${email} and deleted_at is null
  `;
  if (account && account.marker !== "v1") {
    throw new Error(
      "ADMIN_EMAIL already belongs to a Supabase Auth account. Verify its identity and bind its user ID in admin_profiles, or choose a new administrator email.",
    );
  }

  let userId = account?.id;
  if (!userId) {
    const password = process.env.INITIAL_ADMIN_PASSWORD;
    if (!password || password.trim().length < 12) {
      throw new Error(
        "Set INITIAL_ADMIN_PASSWORD to a unique password of at least 12 characters for the first administrator.",
      );
    }
    const { createClient } = await import("@supabase/supabase-js");
    const secret =
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      requireEnv("SUPABASE_SECRET_KEY");
    const client = createClient(
      requireEnv("NEXT_PUBLIC_SUPABASE_URL"),
      secret,
      {
        auth: { autoRefreshToken: false, persistSession: false },
      },
    );
    const { data, error } = await client.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      app_metadata: { quietpress_bootstrap: "v1" },
    });
    if (error) throw error;
    userId = data.user.id;
  }

  await tx`insert into public.admin_profiles (user_id, email, role) values (${userId}, ${email}, 'admin')`;
  console.log("[bootstrap] Initial administrator provisioned.");
}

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
      process.env.SKIP_SUPABASE_BOOTSTRAP === "1"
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

  const target = requireEnv("POSTGRES_URL_NON_POOLING");
  const migrations = await readMigrations();
  if (
    baselineThrough &&
    !migrations.some(({ name }) => name === baselineThrough)
  ) {
    throw new Error(
      "Unknown migration. Supply the exact filename from supabase/migrations.",
    );
  }

  const { default: postgres } = await import("postgres");
  const sql = postgres(target, {
    max: 1,
    prepare: false,
    connect_timeout: 20,
    onnotice: () => {},
  });
  try {
    await sql.begin((tx) => runMigrations(tx, migrations, baselineThrough));
    // Commit the schema before using Auth over HTTP (Auth inserts its own DB row).
    if (!baselineThrough) await sql.begin(ensureInitialAdmin);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(
    "[bootstrap] Failed:",
    error instanceof Error ? error.message : String(error),
  );
  process.exitCode = 1;
});
