# Security

## Supported Version

This project is preparing its first public release at `0.1.0`. Security fixes should target the current `main` branch unless a release branch is created later.

## Reporting

Do not open public issues for sensitive vulnerabilities. Report privately to the repository owner once the GitHub repository exists.

Include:

- Affected route, component, API, or migration.
- Reproduction steps.
- Expected impact.
- Suggested fix if available.

## Current Security Model

- Supabase uses Auth and database RLS. Native PostgreSQL, SQLite and D1 keep database credentials on the server and enforce row and column access in the application adapter.
- Native SQL admin sessions use scrypt password hashes and revocable, hashed session tokens. The setup endpoint requires proof of control of the deployment before provisioning an administrator.
- The product intentionally supports a single-admin operating model.
- Public comments are sanitized before storage and require moderation before display.
- Markdown output is sanitized before public rendering.
- Uploads validate file content MIME and currently allow JPEG, PNG, WebP, and GIF only.
- Remote MCP is disabled by default and must be enabled by an admin in `/admin/ai-access`.
- MCP access requires OAuth Bearer tokens in the `Authorization` header; tokens in URL query parameters are rejected.
- MCP OAuth uses Authorization Code + PKCE, Dynamic Client Registration for compatible clients, hashed tokens at rest, short-lived access tokens, refresh token rotation, scope checks, and exact `/api/mcp` resource audience checks.
- MCP tool calls are audit logged with client, user, scope, request, input/result summaries, hashed IP/user-agent, and success/error status.
- High-risk MCP tools such as publishing, deleting, settings updates, and migration import require explicit confirmation and an idempotency key.
- MCP media URL imports apply SSRF protections and reject non-HTTP(S), localhost/private-network, non-image, oversized, or timed-out downloads.
- Scheduled publishing requires `CRON_SECRET`.
- Security headers are configured in `next.config.mjs`.
- A blank deployment serves the installation wizard. An existing installation with invalid credentials or configuration fails closed. Self-hosted configuration is stored in a private file on a persistent volume. Stateless deployments use a private environment secret. The scheduled-publishing route requires its own secret and rejects requests when it is unset.
- Admin and auth pages receive a per-request CSP nonce from `proxy.ts`; public pages retain static security headers from `next.config.mjs`.
- Public/admin API routes use a shared response wrapper with `x-request-id`, fixed 5xx client messages, and structured server logs.

## Known Gaps

- Rate limiting uses the selected database, but falls back to process-local memory during configuration or database outages.
- Dependency monitoring uses Dependabot plus the scheduled/manual `Dependency Audit` workflow. SAST, secret scanning, and container scanning are still repository/platform setup tasks.
- Automated tests cover key pure logic and security boundaries, but there is no browser E2E suite yet.
- OAuth/MCP endpoints intentionally preserve protocol-specific response shapes; internal API response envelopes use `{ ok, data/error }`.
