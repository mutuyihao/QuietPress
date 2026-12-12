# AI / MCP 操作博客指南

QuietPress 可以作为公网 Remote MCP 服务，让支持 MCP 的 AI 客户端在管理员授权后读取、编辑和管理博客内容。该功能默认关闭，需要管理员在后台手动启用。

## 功能范围

AI 客户端通过 `GET/POST /api/mcp` 连接 QuietPress。服务端使用 MCP Streamable HTTP，认证使用 OAuth Authorization Code + PKCE，并支持 Dynamic Client Registration(DCR)。

当前开放能力：

- 文章：搜索、读取、创建草稿、更新、发布、下线、删除。
- 标签：读取和管理标签。
- 评论：读取待审核评论、审核通过、拒绝。
- 媒体：读取媒体清单、从公网 URL 拉取图片并上传到当前存储 provider。
- 站点设置：读取和更新数据库中的公开站点配置字段。
- 迁移：导出迁移包、预检迁移包、执行迁移导入。
- 统计：读取后台分析摘要。
- Prompts：博客初稿、文章改写、SEO 检查、内容日历、评论回复建议。

不会开放：

- 管理员账号管理。
- 数据库任意 SQL。
- 环境变量、Supabase/S3/R2 密钥读取或修改。
- 存储 provider secret 配置。

## 端点

MCP：

```text
GET /api/mcp
POST /api/mcp
```

OAuth 和发现：

```text
GET  /.well-known/oauth-protected-resource
GET  /.well-known/oauth-authorization-server
POST /oauth/register
GET  /oauth/authorize
POST /oauth/token
POST /oauth/revoke
```

未携带 token 访问 `/api/mcp` 会返回 `401`，并通过 `WWW-Authenticate` 指向 protected-resource metadata。Bearer token 只接受 `Authorization` header，不接受 URL query 参数。

## 权限 Scopes

| Scope               | 能力               |
| ------------------- | ------------------ |
| `posts:read`        | 搜索和读取文章     |
| `posts:write`       | 创建草稿、更新文章 |
| `posts:publish`     | 发布和下线文章     |
| `posts:delete`      | 删除文章           |
| `tags:write`        | 管理标签           |
| `media:write`       | 从 URL 上传图片    |
| `comments:moderate` | 审核评论           |
| `settings:write`    | 更新公开站点设置   |
| `migration:read`    | 导出迁移包         |
| `migration:write`   | 预检和执行迁移导入 |
| `analytics:read`    | 读取统计摘要       |

发布、删除、设置修改和迁移导入等高风险工具要求 `confirm: true` 和 `idempotency_key`。

## 发布、归档、删除与设置变更

这些操作要求 `confirm: true` 和 8–120 字符的 `idempotency_key`。请在发送前持久保存请求。管理员、OAuth 客户端和工具共同限定键的作用域。相同键和参数重试时，服务器只返回原操作回执并标记 `replayed: true`，不会再次执行。换参数重用同一键会收到 `REQUEST_ID_REUSED`。回执与业务变更在同一事务中提交，保存在当前部署中，不随 v2 备份迁移。

- `blog.publish_post`、`blog.archive_post`、`blog.delete_post` 建议传入核对过的 `blog.get_post.content_version` 作为 `expected_version`。若内容已变化，操作被拒绝并返回 `POST_CONFLICT`。旧客户端仍可不传，此时首次执行会操作当时的文章版本。
- 发布与归档返回 `{ id, slug, status, content_version, replayed }`。例如发布后又归档，重放最初的发布请求仍会收到历史发布回执，文章保持归档。需要当前状态或完整正文时请调用 `blog.get_post`。
- 删除文章、`blog.manage_tags` 和 `blog.moderate_comment` 的删除操作返回 `id`、`deleted` 和 `replayed`。删除标签还返回 `slug`。
- `blog.update_site_settings` 只返回本次提交的设置字段以及 `id` 和 `replayed`。需要当前完整设置时请调用 `blog.get_site_settings`。

升级前已执行的上述旧请求没有历史回执，若此前响应丢失，请先重新核对现状。依赖旧版写入返回完整正文或设置的客户端需改用相应读取工具，并确保有 `posts:read` 权限。

## 文章版本与写入重试

`blog.create_post_draft` 需要调用者生成 UUID `request_id`。更新前先用 `blog.get_post` 取得 `content_version`，调用 `blog.update_post` 时传入新的 `request_id` 和这个值作为 `expected_version`。更新与创建返回 `{ id, slug, content_version, request_id, replayed }` 回执；需要完整正文时再调用读取工具。

一次提交及其重试必须使用相同请求标识和相同内容。结果未知时先重放原请求，确认原结果后才为续写生成新标识；同一标识换内容会返回 `REQUEST_ID_REUSED`。`POST_CONFLICT` 表示版本已变化，需重新读取并核对修改，不能自动把最新版本号套在旧内容上强行覆盖。阅读量增长不会造成内容版本冲突。

`blog.import_package` 使用原有 `idempotency_key` 生成按管理员隔离的稳定操作标识。相同包和选项重试会返回已提交的原结果；`MIGRATION_IMPORT_UNCERTAIN` 时继续使用同一键核对，不要换键重复执行“复制导入”。文章写入与迁移导入的回执会持久保存，标签改名或删除不影响已完成文章请求的重放。

旧客户端应重新读取工具 schema，补齐新增的必填参数。参数错误返回 JSON-RPC `-32602`；文章冲突返回 `-32009` 并在 `error.data.code` 中标明原因，迁移状态错误返回 `-32010`。审计持久化失败会单独记入服务端错误日志，不会把已确认的保存结果改成失败。

### 调用方升级

先刷新 `tools/list`。服务端公开的写入工具名称与参数如下；客户端若另有包装名称，需同步更新其参数映射。

| 调用入口                                     | 操作标识                                      | 版本要求                                                                    |
| -------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------- |
| MCP `blog.create_post_draft`                 | 调用者生成并保存 UUID `request_id`            | 无；只创建草稿                                                              |
| MCP `blog.update_post`                       | 每次新修改使用新的 UUID `request_id`          | `expected_version` 必须来自这次编辑所依据的 `blog.get_post.content_version` |
| MCP `blog.import_package`                    | 稳定 `idempotency_key`，8–120 字符；UUID 可用 | 先预检，确认后携带 `confirm: true`                                          |
| 后台 HTTP `POST /api/admin/migration/import` | UUID `operationId`                            | 此字段属于后台 HTTP 接口，MCP 调用仍传 `idempotency_key`                    |

JSON-RPC 外层 `id` 用于关联一次传输请求，不能替代 `request_id` 或 `idempotency_key`。调用方应在**发送前**持久保存工具名称、完整参数和操作标识。网络错误、超时或通用 `-32000` 不能证明写入没有发生；恢复连接后先原样重放，再处理后续修改。服务端不会替旧客户端补请求 ID，也不会自动读取最新版本来绕过冲突检查。

下例省略 OAuth 连接与调用方自己的持久化实现，`client` 表示已连接的 MCP 客户端。`callTool` 返回 MCP 的 `content`，QuietPress 的 JSON 回执位于其中的文本块。

```js
// 生成一次并持久保存 createCall；重试时读取并发送同一个对象。
const createCall = {
  name: "blog.create_post_draft",
  arguments: {
    request_id: crypto.randomUUID(),
    title: "第一篇草稿",
    content_markdown: "草稿正文",
  },
};
const createdResult = await client.callTool(createCall);
const created = JSON.parse(createdResult.content[0].text);

const readResult = await client.callTool({
  name: "blog.get_post",
  arguments: { id: created.id },
});
const loaded = JSON.parse(readResult.content[0].text);

// 根据 loaded.content_markdown 编辑，随后持久保存完整 updateCall。
const updateCall = {
  name: "blog.update_post",
  arguments: {
    id: loaded.id,
    request_id: crypto.randomUUID(),
    expected_version: loaded.content_version,
    content_markdown: "根据刚读取版本修改后的正文",
  },
};
const updatedResult = await client.callTool(updateCall);
const updated = JSON.parse(updatedResult.content[0].text);
```

这里的 UUID 生成代码只在准备**新的逻辑操作**时执行。重试函数不能重新执行它，也不能换成新的 `expected_version`。`replayed: true` 表示返回先前已提交的回执，回执中的版本可能早于文章当前版本；开始新的编辑前应再次读取并核对正文。

迁移导入同样固定整个请求。`migrationPackage` 是原始 v1 包；先调用 `blog.preview_import_package`，核对冲突后再准备下面的参数。示例选择把同 slug 文章另存副本，因此结果未知时尤其不能换键重做。

```js
const importCall = {
  name: "blog.import_package",
  arguments: {
    package: migrationPackage,
    options: {
      importSettings: false,
      importMedia: true,
      postActions: { "existing-post": "duplicate" },
      tagActions: {},
    },
    confirm: true,
    idempotency_key: crypto.randomUUID(),
  },
};
// 持久保存 importCall 后发送；未知结果时原样重放 importCall。
const importedResult = await client.callTool(importCall);
const imported = JSON.parse(importedResult.content[0].text);
// imported 包含 database、media、operationId、attemptId、replayed。
```

### 按错误决定下一步

直接使用 HTTP/JSON-RPC 的调用方必须检查响应的 `error`，不能仅以 HTTP 200 判断成功。SDK 调用方应捕获协议错误并读取其 `code` / `data`。

| JSON-RPC / 业务错误                          | 调用方处理                                                                                                                      |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `-32602`                                     | 根据 `error.data.tool`、`fields`、`issues` 和错误说明更新参数。缺少版本时先读取文章并重新核对编辑；不要由兼容层偷偷补最新版本。 |
| `-32009` / `POST_CONFLICT`                   | 保留本地修改，重新读取、比较并合并。明确形成新操作后生成新 `request_id` 或 `idempotency_key`。                                  |
| `-32009` / `REQUEST_ID_REUSED`               | 核对原先的请求和回执，不同内容应使用独立的请求标识或幂等键。                                                                    |
| `-32009` / `POST_NOT_FOUND`                  | 保留修改并核对文章是否已删除。                                                                                                  |
| `-32010` / `MIGRATION_IMPORT_UNCERTAIN`      | 保留原包、原选项和原键，继续重放核对。                                                                                          |
| `-32010` / `IMPORT_REQUEST_REUSED`           | 同一键对应了不同请求，先核对原操作，不要自动换键重导。                                                                          |
| `-32010` / `MIGRATION_IMPORT_REJECTED`       | 此次数据库导入已确认回滚；修正问题后可以明确开始新操作。                                                                        |
| `-32010` / `MIGRATION_IMPORT_CLEANUP_FAILED` | 内容可能已经提交，媒体清理未完成；保留操作信息并用原键核对。收到成功回执不代表遗留媒体已经清理。                                |
| 网络中断、超时、通用 `-32000`                | 结果未知，先原样重试。重试前不要根据猜测生成新 ID。                                                                             |

参数错误只报告字段位置和校验原因，不回显完整包、正文或非法字段值。查看回执与处理错误时，也应避免把 token 或整份私有内容写入客户端日志。

## 启用步骤

1. 确认已执行所有数据库迁移，包括 OAuth 的 `202606070002_quietpress_mcp_oauth.sql`、`202606070003_mcp_dynamic_client_registration.sql`，以及写入协议的 `202612050002_post_write_protocol.sql`、导入回执的 `202612050003_import_receipts.sql` 以及 `202612120002_mcp_mutations.sql`。SQLite、原生 PostgreSQL 和 D1 需升级到第 5 版或更新版本。数据库升级步骤见 [部署指南](setup.md)。
2. Supabase 部署需确认服务端具有 `SUPABASE_SERVICE_ROLE_KEY`、`SUPABASE_SECRET_KEY` 或安装配置中的服务端密钥；其他数据库沿用安装配置。
3. 部署到 HTTPS 域名。生产环境不要通过明文 HTTP 暴露远程 MCP。
4. 登录后台，进入 `/admin/ai-access`。
5. 点击 `Enable MCP`。
6. 在 AI 客户端中添加 Remote MCP URL：`https://your-domain.com/api/mcp`。
7. 客户端会通过 metadata 自动发现 OAuth 端点，并通过 `/oauth/register` 自注册 client。
8. 浏览器会跳转到 QuietPress 授权页，管理员登录后确认 scopes。
9. 授权成功后，客户端使用 access token 调用 MCP tools。
10. 在 `/admin/ai-access` 查看 OAuth clients、active grants 和 audit logs。

## 客户端接入

### 标准 Remote MCP 客户端

支持 OAuth discovery 和 DCR 的客户端只需要配置 MCP URL：

```text
https://your-domain.com/api/mcp
```

QuietPress 会自动提供：

- Protected Resource Metadata。
- Authorization Server Metadata。
- Dynamic Client Registration。
- Authorization Code + PKCE。
- Refresh token rotation。

### Codex 配置示例

`~/.codex/config.toml`：

```toml
[mcp_servers.quietpress]
enabled = true
url = "https://your-domain.com/api/mcp"
oauth_resource = "https://your-domain.com/api/mcp"
scopes = [
  "posts:read",
  "posts:write",
  "posts:publish",
  "tags:write",
  "media:write",
  "comments:moderate"
]
default_tools_approval_mode = "prompt"
tool_timeout_sec = 120
```

如果客户端要求固定 OAuth callback，可以同时配置固定 callback URL，并在手工 OAuth client 中登记完全一致的 redirect URI。

### Claude / Gemini / 其它客户端

对支持 Remote MCP OAuth discovery 的客户端，使用同一个 MCP URL：

```text
https://your-domain.com/api/mcp
```

如果客户端提示“不支持动态 client registration”或要求手动填写 OAuth client：

1. 进入 `/admin/ai-access`。
2. 在 `Create OAuth Client` 中填写客户端名称。
3. 填写客户端要求的 redirect URI。生产 redirect URI 必须是 HTTPS；本地客户端允许 `http://localhost`、`http://127.0.0.1` 或 `http://[::1]` loopback。
4. 勾选允许的 scopes。
5. 创建后复制 `client_id` 到客户端。

## 手动 DCR 调试

可以用下面的请求验证 `/oauth/register`：

```bash
curl -X POST https://your-domain.com/oauth/register \
  -H "Content-Type: application/json" \
  -d '{
    "client_name": "Local MCP Client",
    "redirect_uris": ["http://localhost:14567/callback"],
    "grant_types": ["authorization_code", "refresh_token"],
    "response_types": ["code"],
    "token_endpoint_auth_method": "none",
    "scope": "posts:read posts:write"
  }'
```

成功时返回 `201` 和 `client_id`。DCR 创建的 client 会显示在 `/admin/ai-access` 的 OAuth Clients 列表中。

## 审计和撤销

每次 MCP tool 调用都会尝试写入 `mcp_oauth_audit_logs`，包含：

- 管理员 user id。
- OAuth client id。
- 授权 scopes。
- tool 名称。
- 输入摘要和结果摘要。
- request id。
- IP hash 和 user-agent hash。
- 成功或失败状态。

撤销方式：

- 在 `/admin/ai-access` 的 Active Grants 中撤销单个 token。
- 禁用某个 OAuth client，阻止该 client 的后续访问。
- 关闭 Remote MCP，整体停止 `/api/mcp` 授权访问。

## 安全行为

- 功能默认关闭。
- access token 和 refresh token 只存 hash。
- access token 短期有效，refresh token 轮换。
- token 的 `resource` 必须精确匹配当前站点的 `/api/mcp`。
- token 不允许通过 URL query 传递。
- 工具 scope 不足时返回 JSON-RPC `-32003`，并在 `error.data.requiredScopes` 中列出所需权限；此类 MCP 响应的 HTTP 状态可以是 `200`。
- 媒体 URL 上传会拒绝非 HTTP(S)、localhost、内网 IP、非图片 MIME、超大文件和超时下载。
- 站点设置工具只更新数据库中的公开配置字段，不读取或修改环境变量和密钥。

## 故障排查

- `401 Unauthorized`: 客户端未登录、token 过期、token 被撤销，或 Remote MCP 未完成 OAuth 流程。
- `403 Forbidden`: Remote MCP 被关闭等传输层拒绝；工具 scope 不足应检查 JSON-RPC `-32003`。
- `invalid_target`: OAuth `resource` 不是当前站点的 `/api/mcp`。
- `invalid_client_metadata`: DCR 请求中的 redirect URI、scope、grant type 或 client metadata 不符合要求。
- `redirect_uri is not registered`: 手工 client 的 redirect URI 和客户端发起授权时的 redirect URI 不完全一致。
- `Remote MCP is disabled`: 后台 `/admin/ai-access` 尚未启用 MCP。

## 发布前检查

- `pnpm lint` 通过。
- `pnpm build` 通过。
- 未登录访问 `/api/mcp` 返回 `401` 和 `WWW-Authenticate`。
- `/.well-known/oauth-protected-resource` 返回当前站点的 `/api/mcp` resource。
- `/.well-known/oauth-authorization-server` 包含 `registration_endpoint`。
- DCR 注册成功后，后台 OAuth Clients 列表出现 dynamic client。
- 使用一个 MCP 客户端完成“创建草稿 -> 管理员授权发布 scope -> 发布文章 -> 前台可见”的完整流程。
- 在独立测试站验证创建和更新同请求重放不新增文章或修订；旧版本更新返回 `POST_CONFLICT`。
- 对 `duplicate` 导入复用原键和原参数，确认只创建一次副本；缺少写入参数应返回可操作的 `-32602`，不执行写入。
