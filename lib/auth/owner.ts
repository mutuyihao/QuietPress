import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import type { D1Executor } from "@/lib/db/d1/transport";

export const OWNER_SESSION_COOKIE = "quietpress_session";
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const HASH_PATTERN = /^scrypt-v1:([a-f0-9]{32}):([a-f0-9]{128})$/;
const OWNER = `SELECT o.id, o.email, o.password_hash, o.credential_version, o.created_at
  FROM d1_owner o JOIN admin_profiles a ON a.user_id = o.id AND a.role = 'admin'`;

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      64,
      { N: 65536, r: 8, p: 1, maxmem: 96 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  });
}

function validPasswordSize(password: string) {
  return password.length > 0 && Buffer.byteLength(password) <= 4096;
}

async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt);
  return `scrypt-v1:${salt.toString("hex")}:${key.toString("hex")}`;
}

async function verifyPassword(password: string, encoded: unknown) {
  if (!validPasswordSize(password)) return false;
  const match = typeof encoded === "string" && HASH_PATTERN.exec(encoded);
  const key = await deriveKey(
    password,
    match ? Buffer.from(match[1], "hex") : Buffer.alloc(16),
  );
  return Boolean(match && timingSafeEqual(Buffer.from(match[2], "hex"), key));
}

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

export function ownerSessionCookie(token: string, secure: boolean) {
  return {
    name: OWNER_SESSION_COOKIE,
    value: token,
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
    path: "/",
    maxAge: SESSION_SECONDS,
  };
}

export async function provisionSqlOwner(
  db: D1Executor,
  email: string,
  password: string,
  initialStorage?: "local",
): Promise<string> {
  email = email.trim().toLowerCase();
  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.length > 254 ||
    password.length < 12 ||
    !validPasswordSize(password)
  ) {
    throw new Error("请填写有效的管理员邮箱和至少 12 位的密码。");
  }
  const id = randomUUID();
  const passwordHash = await hashPassword(password);
  const createdAt = new Date().toISOString();
  const [, , owners] = await db.batch([
    {
      sql: `INSERT INTO d1_owner (singleton, id, email, password_hash, created_at)
        SELECT 1, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM admin_profiles)
        ON CONFLICT(singleton) DO NOTHING`,
      params: [id, email, passwordHash, createdAt],
    },
    {
      sql: `INSERT INTO admin_profiles (user_id, email, role, created_at)
        SELECT id, email, 'admin', created_at FROM d1_owner WHERE id = ?
        ON CONFLICT(user_id) DO NOTHING`,
      params: [id],
    },
    { sql: OWNER },
    ...(initialStorage
      ? [
          {
            sql: "UPDATE site_settings SET storage_provider = ? WHERE id = 'main' AND EXISTS (SELECT 1 FROM d1_owner WHERE id = ?)",
            params: [initialStorage, id],
          },
        ]
      : []),
  ]);
  const owner = owners[0];
  if (owner?.id === id) return id;
  if (
    owner?.email === email &&
    (await verifyPassword(password, owner.password_hash))
  )
    return String(owner.id);
  throw new Error("数据库已有管理员。请使用原管理员凭据继续。");
}

export async function authenticateSqlOwner(
  db: D1Executor,
  email: string,
  password: string,
) {
  const [owner] = await db.query(`${OWNER} WHERE o.email = ?`, [
    email.trim().toLowerCase(),
  ]);
  if (!(await verifyPassword(password, owner?.password_hash)) || !owner)
    return null;
  const token = randomBytes(32).toString("base64url");
  const now = nowSeconds();
  const [, inserted] = await db.batch([
    { sql: "DELETE FROM d1_sessions WHERE expires_at <= ?", params: [now] },
    {
      sql: `INSERT INTO d1_sessions(token_hash, user_id, credential_version, expires_at)
        SELECT ?, o.id, o.credential_version, ? FROM d1_owner o
        JOIN admin_profiles a ON a.user_id = o.id AND a.role = 'admin'
        WHERE o.id = ? AND o.credential_version = ? RETURNING user_id`,
      params: [
        tokenHash(token),
        now + SESSION_SECONDS,
        owner.id,
        owner.credential_version,
      ],
    },
  ]);
  return inserted.length ? token : null;
}

export async function readOwnerSession(db: D1Executor, token?: string) {
  if (!token || !TOKEN_PATTERN.test(token)) return null;
  const [owner] = await db.query(
    `SELECT o.id, o.email, o.created_at FROM d1_sessions s
     JOIN d1_owner o ON o.id = s.user_id AND o.credential_version = s.credential_version
     JOIN admin_profiles a ON a.user_id = o.id AND a.role = 'admin'
     WHERE s.token_hash = ? AND s.expires_at > ?`,
    [tokenHash(token), nowSeconds()],
  );
  if (!owner) return null;
  return {
    id: String(owner.id),
    email: String(owner.email),
    created_at: String(owner.created_at),
    user_metadata: { must_change_password: false },
  };
}

export async function revokeOwnerSession(db: D1Executor, token?: string) {
  if (token && TOKEN_PATTERN.test(token)) {
    await db.query("DELETE FROM d1_sessions WHERE token_hash = ?", [
      tokenHash(token),
    ]);
  }
}

export async function changeOwnerPassword(
  db: D1Executor,
  token: string | undefined,
  current: string,
  next: string,
) {
  if (!token || !TOKEN_PATTERN.test(token) || !validPasswordSize(next))
    return null;
  const currentTokenHash = tokenHash(token);
  const [owner] = await db.query(
    `${OWNER} JOIN d1_sessions s
    ON s.user_id = o.id AND s.credential_version = o.credential_version
    WHERE s.token_hash = ? AND s.expires_at > ?`,
    [currentTokenHash, nowSeconds()],
  );
  if (!owner || !(await verifyPassword(current, owner.password_hash)))
    return null;

  const newHash = await hashPassword(next);
  const newToken = randomBytes(32).toString("base64url");
  const now = nowSeconds();
  const [, , inserted] = await db.batch([
    {
      sql: `UPDATE d1_owner SET password_hash = ?, credential_version = credential_version + 1
        WHERE id = ? AND credential_version = ? AND EXISTS (
          SELECT 1 FROM d1_sessions s JOIN admin_profiles a ON a.user_id = s.user_id AND a.role = 'admin'
          WHERE s.token_hash = ? AND s.user_id = d1_owner.id AND s.credential_version = d1_owner.credential_version
            AND s.expires_at > ?)`,
      params: [
        newHash,
        owner.id,
        owner.credential_version,
        currentTokenHash,
        now,
      ],
    },
    {
      sql: `DELETE FROM d1_sessions WHERE user_id = ? AND credential_version <
        (SELECT credential_version FROM d1_owner WHERE id = ?)`,
      params: [owner.id, owner.id],
    },
    {
      sql: `INSERT INTO d1_sessions(token_hash, user_id, credential_version, expires_at)
        SELECT ?, id, credential_version, ? FROM d1_owner WHERE id = ? AND password_hash = ?
        RETURNING user_id`,
      params: [tokenHash(newToken), now + SESSION_SECONDS, owner.id, newHash],
    },
  ]);
  return inserted.length ? newToken : null;
}
