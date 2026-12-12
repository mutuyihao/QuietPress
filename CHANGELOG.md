# Changelog

## Unreleased

- Added scheduling, rescheduling and cancellation in the editor, plus revision comparison and recovery into an independent draft.
- Guarded bulk publication, archiving and deletion with per-article versions. Local draft recovery now distinguishes rejected tags, uncertain writes and stale receipts.
- Added durable MCP mutation receipts and an optional expected article version. Existing installations require native schema 5 or the pending Supabase migrations. See the [MCP client changes](docs/ai-mcp-access.md).
- Preserved destination URLs and historical links on import. Backups now rewrite image destinations without touching unrelated Markdown, group aliases of local files and offer an explicit option to omit individual view events.
- Corrected analytics date ranges and view counts, comment rendering, cover validation, tag refresh, sitemap indexing and mobile admin navigation.

- Added read-only migration status and deployment checks, explicit new-database initialization, and an existing-site Supabase upgrade path that preserves administrators.
- Updated MCP authoring prompts and retry guidance for request IDs, content versions and import keys, with field-specific parameter errors and real OAuth/database regression coverage.

- Corrected full-library administration search, status counts and global rankings, including unavailable statistics states.
- Added independent content versions, durable save/import receipts, isolated local drafts and explicit conflict review across database backends.
- Split summary and sitemap reads from full articles; moved tag pagination, counts and related-post ranking into database queries and streamed recommendations independently.
- Expired individual article caches immediately and unified equivalent URL cache tags, including rename and visibility changes.
- Added production request/operation timing, log smoke checks, parallel CI gates and historical-upgrade/cross-database restore contracts.

- Added complete local draft recovery for existing articles and preserved edits typed while a save is in flight.
- Hardened shared remote image downloads against private-address redirects, DNS rebinding and unbounded responses.
- Propagated database read failures instead of caching empty content; paginated tags, comments and media, and cached on-demand media usage.
- Added self-contained v2 content backups with original media, checksums, comments, revisions, redirects and atomic empty-site restoration.
- Isolated test installation state and added browser workflows plus PostgreSQL/Supabase/D1 backup transaction regressions.

- Added a first-run installer with local SQLite, standalone PostgreSQL, Supabase and Cloudflare D1, plus an explicit schema migration command for each backend.
- Added persistent local media and file-backed configuration for self-hosted installations.
- Made editor saves atomic across content, tags, redirects and revisions, corrected batch selection after filtering, and tightened comment submission and public field access.
- Validated migration export completeness and import capacity before offering the file for download.

- Added repeatable local Supabase setup and CI checks for administration and public posts.
- Scoped automatic schema updates to Vercel Production, preserved historical migration checksums and replaced the shared first-login password.
- Aligned manual publication timestamps across the editor, bulk actions and MCP.
- Added opt-in stable-release upgrade pull requests for independent installations.

## 0.1.0 - Initial GitHub Release

### Added

- Public blog with paginated homepage, post pages, tag pages, about page, RSS, sitemap, and robots.
- Markdown rendering with HTML sanitization, table of contents, enhanced code blocks, related posts, and share action.
- Admin dashboard with post management, status workflow, batch actions, analytics cards, and trend charts.
- Admin pages for tags, comments, media library, storage provider settings, and site settings.
- Admin migration page and QuietPress v1 import/export APIs for posts, tags, settings, and media URL manifests.
- Admin AI Access page and Remote MCP server with OAuth PKCE, Dynamic Client Registration, scopes, grants, and audit logs.
- Supabase Auth first-admin bootstrap and RLS-backed data access.
- Comments with pending moderation and server-side sanitization.
- Newsletter subscription endpoint and data model are retained for future email notifications; public entry is currently hidden until outbound email is implemented.
- Image upload with MIME sniffing and support for Supabase Storage, S3-compatible storage, and Cloudflare R2.
- Scheduled publishing cron endpoint protected by `CRON_SECRET`.
- GitHub Actions CI for lint and build.
- Docker standalone image with healthcheck.
- Security headers in Next.js config.

### Known Limitations

- Single-admin product model only.
- No test framework yet; release gate is lint + build.
- Rate limiting is in-memory and should be replaced for multi-instance deployments.
- Newsletter UI is disabled; email sending, confirmation, and unsubscribe flows are not implemented yet.
- Revision history supports viewing, not diff or restore.
- License is not selected yet.
