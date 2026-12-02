import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const envFile = new URL("../.env.local", import.meta.url);
const marker = "# QuietPress local development (pnpm dev:setup)";
const cli = "supabase@2.122.1";

function command(file, args, options = {}) {
  const result = spawnSync(file, args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${file} ${args.join(" ")} failed.`);
  return result.stdout;
}

function supabase(...args) {
  return command("pnpm", ["dlx", cli, ...args], {
    shell: process.platform === "win32",
  });
}

async function readLocalConfig() {
  let text;
  try {
    text = await readFile(envFile, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!text.startsWith(marker + "\n")) {
    throw new Error(
      "已有自定义 .env.local。使用现有环境可直接 pnpm dev；要建立独立本地库，请先自行备份并移走该文件。",
    );
  }
  return parseEnv(text);
}

function assertLoopback(value, protocols, name) {
  const url = new URL(value);
  if (
    !protocols.includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  ) {
    throw new Error(`${name} 必须指向本机 Supabase。`);
  }
}

async function main() {
  const existing = await readLocalConfig();
  const docker = spawnSync("docker", ["info"], { stdio: "ignore" });
  if (docker.status !== 0)
    throw new Error("请先安装并启动 Docker，然后重新运行 pnpm dev:setup。");

  console.log("正在启动本地 Supabase，首次运行需要下载容器镜像。");
  supabase("start");
  const status = JSON.parse(supabase("status", "--output", "json"));
  assertLoopback(status.API_URL, ["http:", "https:"], "API_URL");
  assertLoopback(status.DB_URL, ["postgresql:", "postgres:"], "DB_URL");

  const connection = {
    NEXT_PUBLIC_SUPABASE_URL: status.API_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: status.PUBLISHABLE_KEY,
    SUPABASE_SECRET_KEY: status.SECRET_KEY,
  };
  if (
    !connection.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    !connection.SUPABASE_SECRET_KEY
  )
    throw new Error("本地 Supabase 未返回应用所需密钥。");

  const local = existing ?? {
    ...connection,
    NEXT_PUBLIC_SITE_URL: "http://localhost:3000",
    IP_HASH_SECRET: randomBytes(32).toString("hex"),
    ADMIN_EMAIL: "admin@quietpress.test",
    INITIAL_ADMIN_PASSWORD: randomBytes(24).toString("base64url"),
  };
  if (existing) {
    if (Object.entries(connection).some(([key, value]) => local[key] !== value))
      throw new Error(
        "已有 .env.local 和本地 Supabase 地址或密钥不同。请核对本地配置后重试。",
      );
  } else {
    const lines = Object.entries(local).map(
      ([key, value]) => `${key}=${value}`,
    );
    await writeFile(envFile, [marker, ...lines, ""].join("\n"), {
      mode: 0o600,
      flag: "wx",
    });
  }

  command(process.execPath, ["scripts/bootstrap-vercel.mjs", "--apply"], {
    stdio: "inherit",
    env: {
      ...connection,
      POSTGRES_URL_NON_POOLING: status.DB_URL,
      ADMIN_EMAIL: local.ADMIN_EMAIL,
      INITIAL_ADMIN_PASSWORD: local.INITIAL_ADMIN_PASSWORD,
    },
  });

  const { default: postgres } = await import("postgres");
  const sql = postgres(status.DB_URL, { max: 1, onnotice() {} });
  try {
    await sql`
      insert into public.posts (id, title, slug, content_markdown, status, published_at, author_id)
      select 'e2914e47-e8c6-4896-895e-6f56ca476bab', '欢迎使用 QuietPress', 'welcome-to-quietpress',
             '这是本地开发环境中的示例文章，可以在后台编辑。', 'published', now(), user_id
      from public.admin_profiles limit 1
      on conflict do nothing
    `;
  } finally {
    await sql.end();
  }
  console.log(
    "本地环境已就绪。运行 pnpm dev，然后打开 http://localhost:3000/auth/login。管理员邮箱和初始密码在 .env.local。",
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
