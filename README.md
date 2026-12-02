# QuietPress

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fmutuyihao%2FQuietPress&project-name=quietpress&repository-name=quietpress&env=ADMIN_EMAIL,INITIAL_ADMIN_PASSWORD,IP_HASH_SECRET&envDescription=Administrator%20email%2C%20a%20unique%20initial%20password%20%2812%2B%20characters%29%2C%20and%20a%20separate%20random%20secret%20%28openssl%20rand%20-hex%2032%29.&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22supabase%22%2C%22productSlug%22%3A%22supabase%22%7D%5D) 点击左侧 `Deploy` 按钮，即可在 Vercel 一键部署 QuietPress。

QuietPress 是一个基于 Next.js App Router 和 Supabase 的个人博客 CMS 模板，支持 Vercel 一键部署。它包含公开博客、后台管理、Markdown 写作、图片上传、评论审核、阅读统计、RSS、Sitemap、站点设置和多存储后端。

新站点在 Vercel 表单填写管理员邮箱、至少 12 位的独立初始密码，以及用 `openssl rand -hex 32` 生成的 `IP_HASH_SECRET`。选择一个新的 Supabase 项目，首次 Production 部署会建表并创建管理员。已有站点直接在原 Vercel 项目发布新代码，见[升级步骤](docs/setup.md#升级已有生产站)。

English summary: QuietPress is a one-click deployable personal blog CMS built with Next.js and Supabase.

## 功能

- 公开站点：分页文章列表、文章详情、标签页、关于页、RSS、Sitemap、Robots。
- 内容渲染：Markdown 渲染、HTML 消毒、文章目录、代码块增强、相关文章、分享按钮。
- 后台管理：文章 CRUD、草稿/发布/归档、批量发布/归档/删除、标签管理、评论审核、媒体库、存储管理、站点设置。
- 迁移工具：导出/导入 QuietPress v1 迁移包，支持文章、标签、站点设置和媒体 URL 重拉。
- AI 操作：内置 Remote MCP 服务，支持 OAuth PKCE、Dynamic Client Registration、scope 授权、审计和撤销。
- 上传与存储：默认使用 Supabase Storage，也支持 S3 兼容服务和 Cloudflare R2。
- 数据与安全：Supabase Auth、RLS、单管理员启动流程、Zod 输入校验、评论服务端消毒、基础限流、安全响应头、Cron 密钥保护。
- 运维准备：GitHub Actions CI、Docker standalone 镜像、`/api/health` 健康检查。

## 技术栈

- Next.js 16, React 19, TypeScript
- Tailwind CSS 4, Radix UI, lucide-react
- Supabase Auth, Postgres, Storage, RLS
- pnpm 10.28.2
- Docker multi-stage standalone build

## 快速开始

准备 Node.js 22、pnpm 10.28.2 和运行中的 Docker，在项目目录执行以下命令。如果系统装了其他 pnpm 版本，使用 `corepack pnpm` 可按仓库指定版本运行。

```sh
pnpm install --frozen-lockfile
pnpm dev:setup
pnpm dev
```

打开 `http://localhost:3000` 查看示例文章，通过 `/auth/login` 使用本地开发账号。第二天继续开发，Docker 服务仍运行时只需 `pnpm dev`。本地服务已停止时，重新运行 `pnpm dev:setup`。[本地与 Preview 配置](docs/setup.md)

## 环境变量

本地初始化会生成配置。Vercel 的 Supabase 集成提供数据库 URL、公开 key、服务端 key 和迁移用连接串。请分别给 Production 和 Preview 连接生产库、测试库。自定义域名设置 `NEXT_PUBLIC_SITE_URL`；启用计划发布时设置独立的 `CRON_SECRET`。后台可选择 Supabase、S3 或 R2 存储。[完整环境变量示例](.env.example)

## 常用命令

```sh
pnpm dev
pnpm test:release
pnpm build
pnpm start
```

`pnpm build` 构建应用，预渲染时会读取当前环境的公开内容。只有 Vercel 的 Production 发布入口和显式的数据库初始化命令会运行迁移。[构建与升级](docs/setup.md)

## 文档

- [docs/setup.md](docs/setup.md): 本地开发、Supabase 初始化、Vercel 一键部署、Docker 和故障排查。
- [docs/ai-mcp-access.md](docs/ai-mcp-access.md): AI/MCP 操作博客的功能说明、OAuth 接入、客户端配置和安全指南。
- [docs/architecture.md](docs/architecture.md): 架构、路由、数据模型、缓存、安全边界、部署模型和已知限制。
- [docs/release-checklist.md](docs/release-checklist.md): 发布门禁和部署后 smoke test。
- [CHANGELOG.md](CHANGELOG.md): 版本记录。
- [SECURITY.md](SECURITY.md): 安全边界和漏洞报告。

历史审计文档保留在 `docs/project-audit.md` 和 `docs/project-plan.md`，当前状态以 README、setup、architecture 和 release checklist 为准。

## 模板说明

自己的正式站建议直接连接 `mutuyihao/QuietPress` 的 `main`。Deploy Button 给第三方创建独立的仓库和站点；部署者可以选择按稳定版本接收升级 PR，合并后由自己的 Vercel 发布。[跟随稳定版本](docs/setup.md#跟随稳定版本)

QuietPress 当前有意保持单管理员模式，不包含多作者、多管理员、角色权限、邀请机制、邮件订阅发送、修订历史 diff/restore。

## 许可证

尚未选择开源许可证，这是公开发布前的阻断项；在未添加许可证前，默认保留所有权利。
