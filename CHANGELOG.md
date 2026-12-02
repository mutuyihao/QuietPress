# Changelog

## Unreleased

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
