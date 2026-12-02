# 设置与部署

本文档描述本地开发、Supabase 初始化、Vercel 一键部署、Docker 和故障排查。所有命令默认在项目根目录运行。

## 本地开发

准备 Node.js 22、pnpm 10.28.2 和运行中的 Docker，在仓库根目录运行：

```sh
pnpm install --frozen-lockfile
pnpm dev:setup
pnpm dev
```

初始化命令启动本机 Supabase、为开发库执行 QuietPress 迁移、创建开发管理员和示例文章。按命令输出找到本地凭据，用它登录 `http://localhost:3000/auth/login`。重复运行会复用数据。需要停止容器时运行 `pnpm dlx supabase@2.122.1 stop`。已有手工配置的 `.env.local` 请先核对用途；要同时保留远程调试环境，可以在独立工作目录运行本地初始化。

也可以用独立的云端开发库：按 `.env.example` 将该库的连接和初始管理员配置写到 `.env.local`，首次运行 `node --env-file=.env.local scripts/bootstrap-vercel.mjs --apply`，然后运行 `pnpm dev`。这条路径无需本机 Docker。

## Vercel 新站

1. 点击 README 的 Deploy 按钮，选择 Git 仓库和一个新的 Supabase Marketplace 资源。
2. 填写 `ADMIN_EMAIL`、`INITIAL_ADMIN_PASSWORD`（本站独立密码，至少 12 个字符）和 `IP_HASH_SECRET`（用 `openssl rand -hex 32` 生成，并保留它）。Supabase 集成提供公开 URL、公开 key、服务端 key 和 `POSTGRES_URL_NON_POOLING`。
3. 首次 Production 发布会应用数据库迁移并创建管理员。打开 `/auth/login` 登录，再访问 `/api/health` 核对 `data.status` 和 `data.commit`。已有管理员后，可以从 Vercel 环境变量中移除初始密码。
4. 绑定自定义域名后，为 Production 设置 `NEXT_PUBLIC_SITE_URL` 并用当前代码重新部署，同时在 Supabase 配置相应 Auth URL。启用计划发布时设置 `CRON_SECRET`。

## 本地、Preview 和生产

| 环境              | 数据来源                         | 发布方式               |
| ----------------- | -------------------------------- | ---------------------- |
| 本地              | `dev:setup` 启动的本机 Supabase  | `pnpm dev` 热更新      |
| Vercel Preview    | 专用测试项目或 Supabase 测试分支 | PR 触发预览构建        |
| Vercel Production | 原站的生产 Supabase 和存储       | 生产分支新提交触发发布 |

给 Preview 单独配置 Supabase URL、公开 key、服务端 key、存储及 `IP_HASH_SECRET`，并检查集成变量的环境范围。Preview 构建跳过迁移，预览后台执行的发布、上传等操作仍会写到它配置的目标。新测试库需要先初始化，每当 PR 引入新迁移，也需要在这个测试库先执行一次。可以把**测试库**的目标连接和初始化凭据写入 Git 忽略的 `.env.preview.local`，然后运行：

```sh
node --env-file=.env.preview.local scripts/bootstrap-vercel.mjs --apply
```

`pnpm db:apply` 是同一入口，读取当前进程的环境变量。SQL 文件和校验和统一记录在 `public.quietpress_migrations`。已有手工/CLI 迁移的库请参考下面的基线步骤。

## 升级已有生产站

1. 在**原 Vercel 项目**中确认连接的 Git 仓库和 Production Branch。核对正式域名、Supabase 项目标识、存储配置与原有 `IP_HASH_SECRET`，确认数据库有可恢复的备份。原来由模板复制出来的站，应先把新代码合入 Vercel 实际监听的仓库。
2. 先让功能分支的 CI 与独立 Preview 通过。GitHub 的 `main` 分支规则可要求 CI 成功后才允许合并。Vercel 项目使用仓库 `vercel.json` 中的 Build Command；如果以前为了排障设置了 `SKIP_SUPABASE_BOOTSTRAP=1`，须在核对数据库后清除此变量，或先显式运行同一版本的 `--apply`，否则新代码缺少发布文章所需的数据库函数。
3. 已通过旧版 Vercel bootstrap 安装的站，会按原校验和跳过历史迁移，仅执行新增文件。已有管理员直接沿用。早期版本采用过公共初始密码，尚未更换的站主应先在后台修改密码。
4. 如果是**手工建表的旧站**，且脚本提示缺少迁移历史，请先通过数据库记录、备份或逐项核对结构，确认连续执行过的最后一个 SQL 文件。用下面命令登记截至该文件的基线，再执行余下迁移。把占位文件名换成实际核实过的文件名。

   ```sh
   node --env-file=.env.production.local scripts/bootstrap-vercel.mjs --baseline-through "已核对的最后一个迁移文件名.sql"
   node --env-file=.env.production.local scripts/bootstrap-vercel.mjs --apply
   ```

5. 将测试通过的提交合入生产分支。生产域名切换后，核对 `/api/health` 的 commit、后台版本、已有文章和媒体，试发一篇文章。Vercel 的 Redeploy 通常重建被选中的提交，需要选择包含修复的 SHA。回滚应用版本时数据库仍保留已经执行的迁移。

## 必需环境变量

Supabase 使用 `NEXT_PUBLIC_SUPABASE_URL` 以及一组公开/服务端 key。公开 key 支持 `NEXT_PUBLIC_SUPABASE_ANON_KEY` 或 `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`，服务端支持 `SUPABASE_SERVICE_ROLE_KEY` 或 `SUPABASE_SECRET_KEY`。生产 Node 进程还需要 `IP_HASH_SECRET`。所有运行生产构建的 Preview 同样需要独立配置。完整变量见 [.env.example](../.env.example)。

## 存储配置

默认上传到 Supabase Storage 的 `blog-images` bucket。初始 migration 会创建 bucket 和对应 Storage policy。

可选值：

- `STORAGE_PROVIDER=supabase`
- `STORAGE_PROVIDER=s3`
- `STORAGE_PROVIDER=r2`

S3/R2 必需：

```env
S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
S3_ACCESS_KEY_ID=your-access-key
S3_SECRET_ACCESS_KEY=your-secret-key
S3_BUCKET=your-bucket-name
S3_PUBLIC_URL_BASE=https://cdn.example.com
```

可选：

```env
S3_REGION=auto
```

`S3_REGION=auto` 适合 Cloudflare R2；AWS S3 建议使用实际区域，例如 `us-east-1`。

## Cron 配置

计划发布接口：

```text
GET /api/cron/publish-scheduled
Authorization: Bearer <CRON_SECRET>
```

生产环境如果启用计划发布，需要设置：

```env
CRON_SECRET=your-cron-secret
```

## 跟随稳定版本

作者的站可以直接连接主仓库的生产分支。第三方模板副本默认独立维护。希望收到升级 PR 的部署者可以在自己的 GitHub 仓库开启 Actions，并按下面配置：

1. 在 Actions variables 中设置 `QUIETPRESS_UPDATES=true`。
2. 在 Actions secrets 中设置 `QUIETPRESS_UPDATE_TOKEN`，使用仅授权该副本的 fine-grained token，授予 Contents、Pull requests、Workflows 的读写权限，以便提交包含 workflow 更新的 PR 并触发常规 CI。
3. 运行 **QuietPress template updates**，之后每周自动检查。它选取主仓库已发布的稳定 GitHub Release（标签格式 `vX.Y.Z`）。初次运行会从共同的提交历史或初始快照寻找上游版本；若无法识别，请把部署时上游的完整 SHA 写入变量 `QUIETPRESS_UPSTREAM_BASE` 后重跑。
4. 查看升级 PR 的变更和 Preview，合并后由自己的 Vercel 发布。同一版本只提一次。发生合并冲突时工作流会停止并列出文件，此时在本地升级分支按该版本的变更处理冲突。合并后的 `.quietpress-upstream` 记录本次采用的上游 SHA。

## Docker

```powershell
docker build --secret id=quietpress_env,src=.env.production.local -t quietpress .
docker run --env-file .env.production.local -p 3000:3000 quietpress
```

提前用 `--apply` 初始化目标库。上述文件包含目标环境的配置，构建时的 Supabase 地址应能从容器访问。公开配置会随 Next.js 预渲染结果进入镜像。Dockerfile 使用 BuildKit 临时挂载配置、输出 standalone 镜像，并通过 `/api/health` 做健康检查。

## 首次管理员故障排查

已有管理员可继续用原邮箱和密码登录。空站首次安装时，若所填邮箱已属于另一个现有 Supabase Auth 用户，脚本会提示核对身份。可以改用新邮箱，或由数据库所有者核对 Auth 用户 ID 后手工绑定：

```sql
insert into public.admin_profiles (user_id, email, role)
select id, email, 'admin' from auth.users
where id = '<已核实的 Auth 用户 UUID>'::uuid
  and not exists (select 1 from public.admin_profiles);
```
