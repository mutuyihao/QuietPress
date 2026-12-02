# 发布检查清单

本文档用于 QuietPress 发布到 GitHub、Vercel Template 或生产环境前的最终检查。

## 代码门禁

- [ ] `.env` 和 `.env.local` 不会提交。
- [ ] `.env.example` 覆盖所有需要公开说明的变量。
- [ ] `pnpm format:check` 通过。
- [ ] `pnpm lint` 通过。
- [ ] `pnpm typecheck` 通过。
- [ ] `pnpm test:run` 通过。
- [ ] `pnpm test:release` 通过。
- [ ] 本地 `pnpm build` 通过。
- [ ] 构建输出没有动态字体加载超时或远程字体获取失败。
- [ ] `/api/health` 在目标环境返回 `healthy`。
- [ ] 空配置构建成功，启动后首页进入安装向导，健康检查为 `setup_required`。
- [ ] 目标后端初始化、重复迁移和重启后登录通过，已有站点保留原管理员与内容。
- [ ] 如果启用 AI/MCP，确认 `/admin/ai-access` 可打开，`/.well-known/oauth-authorization-server` 包含 `registration_endpoint`。
- [ ] 第一个管理员可以登录 `/admin`。
- [ ] 新站使用独立的管理员密码，已有站升级后可用原账号登录。
- [ ] 上传图片、发布文章、评论审核、站点设置保存均通过手动 smoke test。

## GitHub 仓库

- [ ] 仓库名和描述使用 `QuietPress`。
- [ ] README Deploy Button 使用正确的 canonical `repository-url`。
- [ ] README 区分作者生产分支和部署者自选的稳定版升级 PR。
- [ ] 默认分支为 `main`。
- [ ] 启用 branch protection，要求 CI 通过后合并。
- [ ] Dependabot 已启用，并覆盖 npm 依赖和 GitHub Actions。
- [ ] `Dependency Audit` workflow 可手动触发，且最近一次 `pnpm audit --audit-level high` 无未处理高危漏洞。
- [ ] 仓库公开/私有状态符合预期。
- [ ] 公开发布前完成许可证决策；未添加许可证前不得对外宣称开源授权。

## CI 检查

CI 使用 GitHub runner 上的 Docker 和本地 Supabase 完成安装、重复初始化、数据库回归、构建、文章及后台登录检查。生产密钥仅配置在目标环境中。[CI 工作流](../.github/workflows/ci.yml)

## 部署环境变量

按 [setup.md](setup.md) 核对环境变量与迁移账本。为 Preview 指定测试用 Supabase、存储和密钥。生产发布前核对 Git commit、目标 Supabase、备份和现有管理员，再按[旧站升级流程](setup.md#升级已有生产站)发布。

## 首发版本建议

建议首发版本：`v0.1.0`

发布说明重点：

- QuietPress 支持本地 SQLite、独立 PostgreSQL、Supabase 和 Cloudflare D1。
- 包含公开文章、标签、关于页、RSS、Sitemap 和后台管理。
- 后台支持文章、标签、评论、媒体、存储设置和站点设置。
- 后台支持迁移包导入/导出和 AI/MCP 授权管理。
- Remote MCP 支持 OAuth PKCE、Dynamic Client Registration、scope 授权、审计和撤销。
- 图片上传支持自托管本地目录、Supabase Storage、S3 兼容服务和 Cloudflare R2。
- Vercel 一键部署可以自动初始化 Supabase 和第一个管理员账号。
- 包含 Docker 和 GitHub Actions CI。
- 包含 Vitest 单元测试门禁，覆盖发布关键纯逻辑和安全边界。

不应声称：

- 支持多管理员、角色权限、邀请或多作者管理。
- 有完整自动化测试覆盖。
- 限流适合多实例生产强一致防护。
- 邮件订阅通知已经可用。
- 修订历史支持 diff/restore。

## 发布后 smoke test

- [ ] 首页可访问。
- [ ] 文章详情页可访问。
- [ ] `/rss.xml` 可访问。
- [ ] `/sitemap.xml` 可访问。
- [ ] `/auth/login` 可登录。
- [ ] `/admin` 可访问。
- [ ] 新建草稿成功。
- [ ] 发布文章后首页出现。
- [ ] 上传图片成功。
- [ ] 评论提交进入 `pending`。
- [ ] 后台可以审核评论。
- [ ] `/api/health` 返回 `healthy`。
- [ ] 如果启用 AI/MCP，未登录访问 `/api/mcp` 返回 `401` 和 `WWW-Authenticate`。
- [ ] 如果启用 AI/MCP，DCR 注册后后台 OAuth Clients 出现 dynamic client。
- [ ] 如果启用 AI/MCP，使用 MCP 客户端完成读取文章或创建草稿的 smoke test。
