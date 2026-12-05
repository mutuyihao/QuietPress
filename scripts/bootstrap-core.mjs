import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";

import { join } from "node:path";
const migrationsDir = join(process.cwd(), "supabase", "migrations");
const releaseLockId = 2026060706; // Shared with releases using the original runner.

export function requireEnv(key, env = process.env) {
  const value = env[key]?.trim();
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
      const source = await readFile(join(migrationsDir, name), "utf8");
      const checksum = createHash("sha256").update(source).digest("hex");
      return { name, source, checksum };
    }),
  );
}

function validateHistory(migrations, history) {
  const ordered = [...history].sort((left, right) =>
    left.name.localeCompare(right.name),
  );
  for (let index = 0; index < ordered.length; index++) {
    const row = ordered[index];
    const source = migrations.find((migration) => migration.name === row.name);
    if (!source)
      throw new Error(
        `Unknown recorded migration ${row.name}. Upgrade stopped.`,
      );
    if (migrations[index]?.name !== row.name)
      throw new Error(
        "Migration history is not a contiguous prefix of the release. Upgrade stopped.",
      );
    if (source.checksum !== row.checksum)
      throw new Error(
        `Migration ${row.name} was already applied with a different checksum.`,
      );
  }
  return ordered.map((row) => row.name);
}

async function inspectMigrations(tx, migrations) {
  const [{ hasPosts }] =
    await tx`select to_regclass('public.posts') is not null as "hasPosts"`;
  const [{ hasLedger }] =
    await tx`select to_regclass('public.quietpress_migrations') is not null as "hasLedger"`;
  const history = hasLedger
    ? await tx`select name,checksum from public.quietpress_migrations order by name`
    : [];
  const applied = validateHistory(migrations, history);
  if (applied.length && !hasPosts)
    throw new Error(
      "Migration history exists without the QuietPress schema. Upgrade stopped.",
    );
  const pending = migrations.slice(applied.length).map(({ name }) => name);
  return {
    provider: "supabase",
    state: !hasPosts
      ? "empty"
      : !applied.length
        ? "untracked"
        : pending.length
          ? "pending"
          : "current",
    schemaExists: hasPosts,
    applied,
    pending,
    checksums: applied.length ? "verified" : "untracked",
  };
}

async function existingOwner(tx) {
  const [{ hasProfiles }] =
    await tx`select to_regclass('public.admin_profiles') is not null as "hasProfiles"`;
  const [owner] = hasProfiles
    ? await tx`select user_id from public.admin_profiles where role = 'admin' order by user_id limit 1`
    : [];
  return owner?.user_id ?? null;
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

async function runMigrations(
  tx,
  migrations,
  baselineThrough,
  verifyTarget,
  upgradeOnly = false,
) {
  await takeReleaseLock(tx);
  if (upgradeOnly) {
    const status = await inspectMigrations(tx, migrations);
    if (status.state === "empty")
      throw new Error(
        "Cannot upgrade an empty database. Use the explicit installation flow to initialize it.",
      );
    if (status.state === "untracked")
      throw new Error(
        "Existing QuietPress schema without migration history. Verify and register the baseline before upgrading.",
      );
  }
  if (verifyTarget || upgradeOnly) {
    const ownerId = await existingOwner(tx);
    if (upgradeOnly && !ownerId)
      throw new Error(
        "Existing QuietPress administrator is missing. Upgrade stopped without creating an account.",
      );
    if (verifyTarget) await verifyTarget(ownerId);
  }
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

  const history =
    await tx`select name, checksum from public.quietpress_migrations`;
  validateHistory(migrations, history);
  const recorded = new Map(history.map((row) => [row.name, row.checksum]));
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

  const completed = [];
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
    completed.push(name);
  }
  return completed;
}

function logCompleted(names, baselineThrough = "") {
  for (const name of names)
    console.log(
      `[bootstrap] ${baselineThrough ? "Registered" : "Applied"} ${name}.`,
    );
}

async function migrationConnection(env, operation) {
  const target = requireEnv("POSTGRES_URL_NON_POOLING", env);
  const migrations = await readMigrations();
  const { default: postgres } = await import("postgres");
  const sql = postgres(target, {
    max: 1,
    prepare: false,
    connect_timeout: 20,
    onnotice: () => {},
  });
  try {
    return await operation(sql, migrations);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** Read-only status: no migration ledger, schema or administrator is created. */
export async function inspectSupabaseMigrations(env, verifyTarget) {
  return migrationConnection(env, (sql, migrations) =>
    sql.begin(async (tx) => {
      await tx`set transaction read only`;
      const status = await inspectMigrations(tx, migrations);
      if (verifyTarget) await verifyTarget(await existingOwner(tx));
      return status;
    }),
  );
}

/** Upgrade only an existing, tracked installation; never provision an Auth user. */
export async function upgradeSupabase(env, verifyTarget) {
  return migrationConnection(env, async (sql, migrations) => {
    const completed = await sql.begin((tx) =>
      runMigrations(tx, migrations, "", verifyTarget, true),
    );
    logCompleted(completed);
    return sql.begin(async (tx) => {
      await tx`set transaction read only`;
      return inspectMigrations(tx, migrations);
    });
  });
}

async function ensureInitialAdmin(tx, env) {
  await takeReleaseLock(tx);
  const [existing] =
    await tx`select user_id from public.admin_profiles where role = 'admin' order by user_id limit 1`;
  if (existing) return existing.user_id;

  const email = requireEnv("ADMIN_EMAIL", env).toLowerCase();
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
    const password = env.INITIAL_ADMIN_PASSWORD;
    if (!password || password.trim().length < 12) {
      throw new Error(
        "Set INITIAL_ADMIN_PASSWORD to a unique password of at least 12 characters for the first administrator.",
      );
    }
    const { createClient } = await import("@supabase/supabase-js");
    const secret =
      env.SUPABASE_SERVICE_ROLE_KEY || requireEnv("SUPABASE_SECRET_KEY", env);
    const client = createClient(
      requireEnv("NEXT_PUBLIC_SUPABASE_URL", env),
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
  return userId;
}

/** @param {Record<string, string | undefined>} env
 * @param {string} [baselineThrough]
 * @param {(sqlOwnerId: string | null) => Promise<void>} [verifyTarget]
 */
export async function initializeSupabase(
  env,
  baselineThrough = "",
  verifyTarget,
) {
  const target = requireEnv("POSTGRES_URL_NON_POOLING", env);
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
    const completed = await sql.begin((tx) =>
      runMigrations(tx, migrations, baselineThrough, verifyTarget),
    );
    logCompleted(completed, baselineThrough);
    // Commit the schema before using Auth over HTTP (Auth inserts its own DB row).
    if (!baselineThrough)
      return await sql.begin((tx) => ensureInitialAdmin(tx, env));
  } finally {
    await sql.end({ timeout: 5 });
  }
}
