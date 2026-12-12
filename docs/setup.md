# 设置与部署

## 首次安装

1. 在项目目录运行 `corepack pnpm install --frozen-lockfile`。自托管用 `corepack pnpm setup:key` 从服务器取得安装密钥，随后用 `corepack pnpm dev` 启动。本地 SQLite 需要 Node.js 22.13 或更新版本的 22.x。
2. 打开首页，空站会进入 `/install`。选择数据库，再填写站点的实际访问地址、站名、管理员邮箱、至少 12 个字符的密码和安装密钥。向导完成迁移并创建管理员，安装完成后进入登录页。
3. 重启时继续使用同一数据目录。默认位置为项目下的 `.quietpress/`，也可将 `QUIETPRESS_DATA_DIR` 设为持久卷的绝对路径。安装密钥、运行配置及 SQLite 文件由服务账号私有保存。本地媒体位于该目录的 `media/`。
4. 向导使用一次安装锁。连接或权限错误可修正后用相同的管理员凭据重试。安装进程意外退出时，操作系统会释放文件锁，重启后可继续。已有安装文件或环境配置的站点将关闭安装入口。

| 安装选项      | 数据位置和权限                                                                                                                                                  | 媒体                                         |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| 本地 SQLite   | 自动在持久卷创建 `quietpress.sqlite`，适合单机部署                                                                                                              | 默认本地目录                                 |
| PostgreSQL    | PostgreSQL 13+；可使用有建 schema 权限的普通账号，或请 DBA 预建归该账号所有的 `quietpress` schema。其余业务表与数据库角色由原系统管理。远程连接建议启用证书校验 | 持久卷上默认本地目录，平台密钥模式可配 R2/S3 |
| Supabase      | 项目 URL、publishable/anon key、secret/service role key 和 Postgres 连接串应指向同一项目。连接串用于安装和升级，管理员密码通过 Supabase Auth 管理               | 默认 Supabase Storage                        |
| Cloudflare D1 | 创建 D1 数据库，在账户控制台取得账户 ID、库 ID 和限于目标账户的 D1 写入令牌。Node 应用通过 D1 REST API 连接，托管主机和数据库可分别选择                         | 可稍后连接 R2/S3，先完成安装和写作           |

### 先安装程序，再手动迁移数据库

`corepack pnpm db:migrate` 会读取现有安装配置，执行该后端的 schema 升级。命令不会在目标缺失时默默建立空库：首次预建需明确提供数据库类型和 `--initialize`，稍后再通过浏览器创建管理员。原生 SQL 后端按版本和名称核对账本与必要结构；Supabase 按 SQL 文件名与校验和核对连续账本。重复升级会保留已有内容。

```sh
# 先在本机准备 SQLite，再启动欢迎页
corepack pnpm db:migrate sqlite --initialize
corepack pnpm setup:key
corepack pnpm dev
```

也可以在 Git 忽略的 `.env.local` 中提供 `QUIETPRESS_DATABASE_URL`，运行 `corepack pnpm db:migrate postgres --initialize` 预建自己的 PostgreSQL 数据库表。首次安装时在向导中选择相同连接。现有 D1 站使用 `corepack pnpm db:migrate d1`。Supabase 站升级时需临时提供 `POSTGRES_URL_NON_POOLING`，旧站的基线登记见下文。

已有站点先在副本上验证升级，并保留可恢复的数据库原生备份、安装配置与媒体。SQLite 使用在线备份接口或在停写后制作完整快照，不能只复制正在写入的 `.sqlite` 文件而遗漏 WAL。原始备份包含账号与密钥，应放在服务账号私有目录中；v2 内容备份不包含账号、会话和操作回执，不能替代整库回滚备份。

```sh
# 只读查看目标和待执行迁移
corepack pnpm db:migrate --status
# 完成备份及副本演练后，升级当前安装
corepack pnpm db:migrate
# 迁移门禁：没有待执行迁移，账本校验通过
corepack pnpm db:migrate --check
```

`--status` 不建表、不建库，合法的待升级、空库或缺失状态也可返回退出码 0。`--check` 仅在账本达到当前版本并通过检查时返回 0；待升级、空库、缺失或无账本返回 2；配置、账本或结构错误返回 1。原生后端还检查必要表列、索引与版本触发器；Supabase 检查 schema 存在性、账本连续性和 SQL 校验和，函数行为仍需 SQL 契约与接口回归确认。没有安装配置时需明确数据库类型。原生旧账本没有历史 SQL 校验和，结构校验不等于证明过去执行过完全一致的 SQL。

这些命令负责建表与升级表结构。把内容从 SQLite 搬到 PostgreSQL 等另一后端时，先初始化目标站，再从原站后台导出 v1 迁移包，在目标站预检和导入。v1 包含文章、标签、设置和媒体 URL，导入媒体期间需要原文件可由目标服务器通过公开 HTTP(S) 访问。从本机开始迁移时，引用 localhost 或私网的图片应先复制到目标存储并更新链接。评论、修订和管理员账号各自保留在原数据库。

**已有站点升级**　SQLite、原生 PostgreSQL 和 D1 的当前 schema 版本为 5，新增 `mcp_mutations` 操作回执表。Supabase 在 2026-12-05 的迁移之后新增 `202612120001` 至 `202612120004`，分别处理版本检查、MCP 操作、导入地址和省略阅读明细的备份。请执行账本中所有待应用迁移，保留历史迁移及校验和。

升级 MCP 客户端时请重新读取工具定义。发布与归档返回操作回执，修改设置只返回本次提交的字段。需要读取最新状态时用 `blog.get_post` 或 `blog.get_site_settings`。升级前的旧请求没有新回执，先核对现状再操作。参见 [MCP 操作说明](ai-mcp-access.md#发布归档删除与设置变更)。

v1 迁移会保留目标站域名。要更换地址，在目标站设置中单独修改。预检会标出历史链接，原地址可保留并将新文章另存为副本。分配副本地址时优先保留迁移包中的文章地址，避免导入顺序改变结果。

v1 导入的每次操作使用固定 `operationId`，把导入计数、媒体清单和内容一起提交。响应丢失时用同一操作标识和原始包、选项重试，服务端会先核对回执。页面会锁住未确认的请求，刷新后可从本标签页存储恢复；浏览器存储空间不足时会提示下载操作信息。结果未知时图片会保留，只有确认回滚或确认其他尝试已经提交，才清理本次尝试的文件。遇到清理失败，先保存页面的操作信息并核对媒体库；“内容已确认”不表示失败的文件清理已自动完成。

### 可离线恢复的内容备份

后台“内容迁移与备份”中的“下载完整备份”生成 `quietpress-backup-v2.json`。与 v1 内容合并工具不同，v2 保存文章、标签及关联、评论回复、修订、旧 slug、订阅记录、阅读事件，以及当前媒体库和文章/关于页/历史修订引用的原始图片。图片和内容清单带 SHA-256 校验；任何图片读取失败都会中止导出，不提供缺图的成功备份。本地图片直接从存储读取，无须将 localhost 暴露到公网。

恢复步骤：先初始化一个空站并配置其媒体存储，在迁移页面选择 v2 文件，核对数量后点击“确认恢复到空站”。服务端先校验文件和关联，再上传图片，最后以单次数据库事务写入内容。目标站已有文章、标签或订阅记录时拒绝恢复；需要合并到已有站点时继续使用 v1。恢复保留目标站域名、管理员、存储和 OAuth 配置；源文章和修订归属目标管理员，保留原来的作者显示名称。备份不包含账号密码、安装密钥、OAuth 令牌和审计日志。

默认备份包含逐次阅读记录。如果仅阅读明细超出单表容量，可显式选择保留文章阅读总数并省略逐次记录。此模式下载 `quietpress-backup-v2-no-view-events.json`，历史趋势图无法由阅读总数还原。备份不会清理源站记录。其它内容仍需满足相同的行数与文件大小限制。

本地媒体库中同一张图片的相对和绝对地址，以及带查询参数或片段的引用，可共用一个文件。旧 v2 备份仍可读取，带图片别名或省略阅读明细的新包请在升级后的目标站恢复。未配置 R2 的 D1 纯文本站可直接导出；内容含图片、存储配置不完整或无法读取媒体库时，导出会提示处理原因。

保存版本令牌和操作回执属于当前部署状态，不进入 v2 内容备份。旧 v2 文件仍可恢复；目标文章会取得新版本，原浏览器中的旧草稿不能借旧版本号静默覆盖恢复后的内容。

单包上限 64 MiB，每张图片 10 MiB，每张内容表最多 50,000 条。部署平台/反向代理可能有更低的上传或执行时限；大站应使用数据库及对象存储原生快照。D1 还受单行 2 MB 和整批 30 秒时限约束，超过行容量的包会在上传媒体前拒绝。[D1 限制](https://developers.cloudflare.com/d1/platform/limits/)

如果数据库已提交但网络响应丢失，恢复接口会报告“结果尚无法确认”并保留上传图片；先核对目标站内容再重试，避免误删已被文章使用的图片。备份含评论邮箱等私密内容，应按站点数据保管。

已有 Supabase 站点按上文升级流程执行所有待应用迁移。SQLite、原生 PostgreSQL 和 D1 的备份读写复用现有内容表。

### 从历史修订另存草稿

在编辑页的修订历史中选中一条记录，核对修订与当前已保存版本的标题、摘要和正文。长文显示首处差异附近的节选。选择“恢复为新草稿”会用数据库里的完整修订创建一篇独立草稿，不包含封面、标签、SEO 和原来的发布计划。原文与未保存输入不变。若网络中断，使用同一对话框的重试按钮确认结果。

### 回归测试

`pnpm test:release` 运行格式、Lint、类型与 Vitest 检查。测试为每个文件使用临时安装目录并隔离部署凭据，不读取开发者现有站点；数据库集成测试仅使用显式指定的测试连接。

先 `pnpm build`，再运行 `pnpm test:e2e`。浏览器测试在 `127.0.0.1:3217` 启动独立的生产 standalone 服务，自动安装临时 SQLite 站点并在退出时删除测试数据。macOS 本机使用已安装的 Chrome；CI 使用 `pnpm exec playwright install --with-deps chromium` 安装 Chromium。覆盖编辑发布、旧文草稿恢复、保存期间续写、评论提交审核、评论/媒体分页及完整备份下载。测试会复制静态资源到 standalone 输出，现有开发站点和媒体目录不参与测试。

### 先发布到 Vercel，再选择数据库

README 的 Deploy 按钮支持先发布空站。准备安装时，在目标 Vercel 环境添加私密变量 `QUIETPRESS_SETUP_TOKEN`（可用 `openssl rand -hex 32` 生成）并重新部署使其生效。在欢迎页选择数据库，用该密钥完成初始化。将完成页生成的**整段 JSON** 保存为目标环境私密变量 `QUIETPRESS_INSTALLATION`，重新部署后即可登录。此时可移除安装密钥。各 Preview 和 Production 环境应使用各自的数据库及密钥。

Vercel 实例的本地文件系统不适合持久保存数据库或配置，因此向导在此模式下提供托管数据库选项。其它只读或多实例部署可设置 `QUIETPRESS_CONFIG_STORE=environment` 走同一流程。自托管持久卷模式会自动写入运行配置。[Vercel 文件系统说明](https://vercel.com/docs/functions/runtimes)

## 使用本地 Supabase 开发

准备 Node.js 22、pnpm 10.28.2 和运行中的 Docker，在仓库根目录运行：

```sh
pnpm install --frozen-lockfile
pnpm dev:setup
pnpm dev
```

初始化命令启动本机 Supabase、为开发库执行 QuietPress 迁移、创建开发管理员和示例文章。按命令输出找到本地凭据，用它登录 `http://localhost:3000/auth/login`。重复运行会复用数据。需要停止容器时运行 `pnpm dlx supabase@2.122.1 stop`。已有手工配置的 `.env.local` 请先核对用途；要同时保留远程调试环境，可以在独立工作目录运行本地初始化。

也可以用独立的云端开发库：按 `.env.example` 将该库的连接和初始管理员配置写到 `.env.local`，首次运行 `node --env-file=.env.local scripts/bootstrap-vercel.mjs --apply`，然后运行 `pnpm dev`。这条路径无需本机 Docker。

## 使用 Vercel Supabase 集成自动安装

1. 在 Vercel 导入 Git 仓库，选择一个新的 Supabase Marketplace 资源并配置下列变量。
2. 填写 `ADMIN_EMAIL`、`INITIAL_ADMIN_PASSWORD`（本站独立密码，至少 12 个字符）和 `IP_HASH_SECRET`（用 `openssl rand -hex 32` 生成，并保留它）。Supabase 集成提供公开 URL、公开 key、服务端 key 和 `POSTGRES_URL_NON_POOLING`。
3. 首次 Production 发布会应用数据库迁移并创建管理员。打开 `/auth/login` 登录，再访问 `/api/health` 核对 `data.status` 和 `data.commit`。已有管理员后，可以从 Vercel 环境变量中移除初始密码。
4. 绑定自定义域名后，为 Production 设置 `NEXT_PUBLIC_SITE_URL` 并用当前代码重新部署，同时在 Supabase 配置相应 Auth URL。启用计划发布时设置 `CRON_SECRET`。

## 本地、Preview 和生产

| 环境              | 数据来源                         | 发布方式               |
| ----------------- | -------------------------------- | ---------------------- |
| 本地              | `dev:setup` 启动的本机 Supabase  | `pnpm dev` 热更新      |
| Vercel Preview    | 专用测试项目或 Supabase 测试分支 | PR 触发预览构建        |
| Vercel Production | 原站的生产 Supabase 和存储       | 生产分支新提交触发发布 |

Vercel Preview 仅配置 Supabase URL、公开 key 和 `IP_HASH_SECRET` 时会展示只读博客，可以阅读文章、搜索和查看已审核评论。写入、后台登录、安装和定时任务在此模式下关闭。

要测试完整后台，请给 Preview 单独配置测试库的 Supabase URL、公开 key、服务端 key、存储及 `IP_HASH_SECRET`，并检查集成变量的环境范围。Preview 构建跳过迁移，预览后台执行的发布、上传等操作仍会写到它配置的目标。新测试库需要先初始化，每当 PR 引入新迁移，也需要在这个测试库先执行一次。可以把**测试库**的目标连接和初始化凭据写入 Git 忽略的 `.env.preview.local`，然后运行：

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
   node --env-file=.env.production.local scripts/bootstrap-vercel.mjs --upgrade
   ```

5. 执行 `node --env-file=.env.production.local scripts/bootstrap-vercel.mjs --check` 确认没有待执行迁移；可用 `--status` 只读查看待升级项。已有 Supabase 站点手动升级使用 `--upgrade`，仅升级数据库，不创建或重置管理员；`--apply` 和无参 Vercel 自动入口保留首次初始化及中断恢复语义。后两者会沿用已有管理员，但在 schema 已提交、管理员尚未创建时仍会继续首次账号配置；核对旧站升级时应使用 `--upgrade`。
6. 将测试通过的提交合入生产分支。生产域名切换后，核对 `/api/health` 的 commit、后台版本、已有文章和媒体，试发一篇文章。Vercel 的 Redeploy 通常重建被选中的提交，需要选择包含修复的 SHA。回滚应用版本时数据库仍保留已经执行的迁移。旧版原生迁移器会拒绝更高版本账本，本轮没有降级迁移；需要整库恢复时先停写，确认保留升级后的新增数据，再恢复迁移前备份并使用匹配的旧程序，不能手工删账本来伪装降级。

## 必需环境变量

Supabase 使用 `NEXT_PUBLIC_SUPABASE_URL` 以及一组公开/服务端 key。公开 key 支持 `NEXT_PUBLIC_SUPABASE_ANON_KEY` 或 `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`，服务端支持 `SUPABASE_SERVICE_ROLE_KEY` 或 `SUPABASE_SECRET_KEY`。生产 Node 进程还需要 `IP_HASH_SECRET`。所有运行生产构建的 Preview 同样需要独立配置。完整变量见 [.env.example](../.env.example)。

## 存储配置

封面支持本站媒体库、Supabase 存储以及构建时配置的图片来源。使用自定义图片域名时，在构建环境配置 `S3_PUBLIC_URL_BASE` 或对应的 `NEXT_PUBLIC_SUPABASE_URL`，并保持运行环境一致。更换域名后重新构建。编辑器会提示无法显示的新地址，已有文章仍可修改正文。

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

计划时间按编辑器所在时区输入，保存为 UTC。到达计划时间后，首次成功执行的定时任务会发布文章。仓库的 `vercel.json` 默认每天 UTC 12:00 扫描一次，对应北京时间 20:00。若当日扫描后才到期，默认需要等到次日。自托管请单独配置调度器调用以下接口；仅设置密钥不会自动启动定时任务。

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

```sh
docker build -t quietpress .
docker run -d --name quietpress -p 3000:3000 -v quietpress-data:/app/.quietpress quietpress
docker exec quietpress node scripts/setup-key.mjs
```

打开首页输入容器内取得的安装密钥。换镜像时复用 `quietpress-data` 卷。镜像内已包含迁移工具；先运行 `docker exec quietpress node .quietpress-tools/migrate.cjs --status`，备份并演练后用不带模式参数的同一命令升级，最后用 `--check` 验证。

已有 Supabase 站如需在构建时预渲染内容，仍可传入 `docker build --secret id=quietpress_env,src=.env.production.local -t quietpress .`，运行容器时使用对应的 `--env-file`。构建密钥通过 BuildKit 临时挂载。

## 首次管理员故障排查

已有管理员可继续用原邮箱和密码登录。空站首次安装时，若所填邮箱已属于另一个现有 Supabase Auth 用户，脚本会提示核对身份。可以改用新邮箱，或由数据库所有者核对 Auth 用户 ID 后手工绑定：

```sql
insert into public.admin_profiles (user_id, email, role)
select id, email, 'admin' from auth.users
where id = '<已核实的 Auth 用户 UUID>'::uuid
  and not exists (select 1 from public.admin_profiles);
```
