# QuietPress

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fmutuyihao%2FQuietPress&project-name=quietpress&repository-name=quietpress)

QuietPress 是单管理员个人博客，提供 Markdown 写作、评论审核、阅读统计和 RSS。可以先在本机、Docker 或 Vercel 启动应用，首次打开首页后再通过安装向导选择数据库、建表和创建管理员。已配置的 Supabase 站点沿用现有账号和数据。

| 数据库        | 适用场景                                    | 安装时提供                                          |
| ------------- | ------------------------------------------- | --------------------------------------------------- |
| 本地 SQLite   | 个人电脑或有持久卷的服务器                  | 直接选择即可，文章和媒体默认保存在本机              |
| PostgreSQL    | 用户自己的数据库或托管 PostgreSQL           | 连接串及一个可创建或拥有 `quietpress` schema 的账号 |
| Supabase      | 希望使用 Supabase Auth、Postgres 和 Storage | 项目 URL、公开及服务端密钥、用于迁移的数据库连接串  |
| Cloudflare D1 | 在 Cloudflare 存储博客数据                  | 账户 ID、数据库 ID、有 D1 写入权限的 API 令牌       |

## 功能

- 公开站点：分页文章列表、文章详情、标签页、关于页、RSS、Sitemap、Robots。
- 内容渲染：Markdown 渲染、HTML 消毒、文章目录、代码块增强、相关文章、分享按钮。
- 后台管理：文章 CRUD、计划发布、批量发布/归档/删除、标签管理、评论审核、媒体库、存储管理、站点设置。
- 写作保护：独立本地草稿、多窗口版本冲突检查、按文章版本批量操作、修订核对与另存为新草稿、保存回执及断网重试，后台检索覆盖全站文章。
- 迁移工具：导出/导入 QuietPress v1 迁移包，支持文章、标签、站点设置和媒体 URL 重拉。
- 完整内容备份：v2 包内保存原始图片与校验值、评论、修订、旧链接和阅读记录，可在源站离线时恢复到空站。
- AI 操作：内置 Remote MCP 服务，支持 OAuth PKCE、Dynamic Client Registration、scope 授权、审计和撤销。
- 上传与存储：自托管支持本地媒体目录，也支持 Supabase Storage、S3 和 Cloudflare R2。
- 数据与安全：单管理员认证、Supabase RLS 或服务端 SQL 访问控制、Zod 输入校验、评论服务端消毒、基础限流、安全响应头、Cron 密钥保护。
- 运维准备：GitHub Actions CI、Docker standalone 镜像、`/api/health` 健康检查。

## 技术栈

- Next.js 16, React 19, TypeScript
- Tailwind CSS 4, Radix UI, lucide-react
- SQLite, PostgreSQL, Supabase 或 Cloudflare D1
- pnpm 10.28.2
- Docker multi-stage standalone build

## 快速开始

准备 Node.js 22.13 或更新的 22.x 版本，在项目目录运行以下命令。安装密钥用于验证部署者身份，仅在终端显示。

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm setup:key
corepack pnpm dev
```

打开 `http://localhost:3000`，选择本地 SQLite、填写站名和管理员凭据即可开始写作。第二次启动复用同一数据目录。也可以在第一步输入自己的 PostgreSQL 连接串，或选 Supabase、Cloudflare D1。[安装与数据库迁移](docs/setup.md)

## 环境变量

向导模式可以使用空环境启动。自托管将配置保存在默认的 `.quietpress/` 目录。Vercel 将完成安装后的配置保存为私密环境变量 `QUIETPRESS_INSTALLATION`。使用旧版 Supabase 环境变量部署的站点继续走原有启动流程。[环境变量示例](.env.example)

## 常用命令

```sh
pnpm dev
pnpm db:migrate --status
pnpm db:migrate
pnpm db:migrate --check
pnpm test:release
pnpm build
pnpm test:e2e
pnpm benchmark:content --output /tmp/quietpress-content-benchmark.json
pnpm start
```

`pnpm build` 构建应用，预渲染时会读取当前环境的公开内容。空配置也可构建。安装向导、显式迁移命令及已配置的 Vercel Production Supabase 发布入口会运行数据库迁移。[构建与升级](docs/setup.md)

已有安装请先[备份并演练升级](docs/setup.md#先安装程序再手动迁移数据库)。原生 SQL 当前版本为 5，Supabase 请执行所有待应用迁移。迁移命令默认升级已有安装；新库预建需显式执行 `pnpm db:migrate sqlite --initialize`（或选定其它数据库）。`--status` 只读查看，`--check` 可作为部署门禁。

## 文档

- [docs/setup.md](docs/setup.md): 本地开发、Supabase 初始化、Vercel 一键部署、Docker 和故障排查。
- [docs/ai-mcp-access.md](docs/ai-mcp-access.md): AI/MCP 操作博客的功能说明、OAuth 接入、客户端配置和安全指南。
- [docs/architecture.md](docs/architecture.md): 架构、路由、数据模型、缓存、安全边界、部署模型和已知限制。
- [docs/release-checklist.md](docs/release-checklist.md): 发布门禁和部署后 smoke test。
- [docs/performance-baseline.md](docs/performance-baseline.md): 固定数据集、读取基准及实测结果。
- [docs/optimization-implementation.md](docs/optimization-implementation.md): 六项优化的实现、回归与升级说明。
- [CHANGELOG.md](CHANGELOG.md): 版本记录。
- [SECURITY.md](SECURITY.md): 安全边界和漏洞报告。

历史审计文档保留在 `docs/project-audit.md` 和 `docs/project-plan.md`，当前状态以 README、setup、architecture 和 release checklist 为准。

## 模板说明

自己的正式站建议直接连接 `mutuyihao/QuietPress` 的 `main`。Deploy Button 给第三方创建独立的仓库和站点；部署者可以选择按稳定版本接收升级 PR，合并后由自己的 Vercel 发布。[跟随稳定版本](docs/setup.md#跟随稳定版本)

QuietPress 当前有意保持单管理员模式，不包含多作者、多管理员、角色权限、邀请机制、邮件订阅发送。

## 许可证

尚未选择开源许可证，这是公开发布前的阻断项；在未添加许可证前，默认保留所有权利。
