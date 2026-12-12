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
- [ ] 构建后 `pnpm test:e2e` 通过，草稿恢复、慢保存续写、评论审核和分页均正常。
- [ ] 多窗口旧版本保存或删除被拒绝，批量操作逐篇提示已改变的内容。丢失保存响应后同请求重试不会多建文章。
- [ ] 核对修订另存产生独立草稿，计划时间可调整和取消，未到期内容不公开。
- [ ] 阅读趋势图显示真实计数，七天范围包含当日在内共七个日期。
- [ ] 升级后复测归档操作，再重放旧发布请求，文章仍保持归档。
- [ ] 导入提交后丢响应可用同一操作标识确认，未知结果不删除引用中的图片。
- [ ] 重命名后已预取的旧链接首次访问即指向新文章，下线内容及历史别名查询立即失效。
- [ ] `node scripts/smoke-observability.mjs` 验证生产日志、请求标识和计划发布心跳。
- [ ] 历史提交生成的固定旧版数据库能升级，原管理员密码与内容保留。
- [ ] 独立测试库完成 SQLite → PostgreSQL → SQLite 的含媒体备份恢复。
- [ ] 在隔离空站恢复 v2 备份，核对图片、评论回复、修订和旧链接；校验损坏包及非空站均被拒绝。
- [ ] 构建输出没有动态字体加载超时或远程字体获取失败。
- [ ] `/api/health` 在目标环境返回 `healthy`。
- [ ] 空配置构建成功，启动后首页进入安装向导，健康检查为 `setup_required`。
- [ ] 目标后端初始化、重复迁移和重启后登录通过，已有站点保留原管理员与内容。
- [ ] 迁移前保存可恢复的数据库原生备份、安装配置及媒体，并在副本上完成演练；逐表核对原数据、账号和会话。
- [ ] `pnpm db:migrate --status` 指向预期安装；升级后 `pnpm db:migrate --check` 返回 0，再次升级不改变数据和版本。
- [ ] Supabase 手动旧站升级使用 `--upgrade`，不重新创建管理员；没有缺失、未知或校验和不匹配的历史迁移。
- [ ] MCP 调用方刷新工具定义；创建/更新使用固定 UUID `request_id`，更新携带已读取的 `expected_version`，未知结果重试原参数，版本冲突先核对再提交。
- [ ] MCP 导入重试保留原 `idempotency_key`、原包与选项，缺参数和冲突错误可指导调用方恢复。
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

CI 将代码检查、浏览器构建、D1、PostgreSQL/Supabase 分为四个并行任务。保留原 `lint-and-build` 检查名称作为汇总门禁，任何任务失败、取消或跳过都不能通过。浏览器任务始终上传报告，失败时保留 trace 与截图。

GitHub runner 上的本地 Supabase 执行两次初始化、全部 SQL 契约、完整配置构建与生产 smoke；原生 PostgreSQL 使用普通 owner 的 native、backup、cross 三个独立库。另一个最小 Supabase 兼容空库验证真实旧迁移升级、原数据保全和只读检查。SQLite 浏览器站点、Miniflare D1、历史版本升级及跨后端备份均使用隔离夹具。生产密钥只配置在目标环境中。[CI 工作流](../.github/workflows/ci.yml)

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
