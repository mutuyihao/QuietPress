-- New Supabase projects may create tables without Data API privileges.
-- The existing RLS policies continue to control which rows each role can use.
grant usage on schema public to anon, authenticated, service_role;

grant select on public.posts, public.tags, public.post_tags, public.site_settings,
  public.post_slug_redirects, public.comments to anon;
grant insert on public.comments, public.newsletter_subscribers, public.view_events to anon;
grant usage on sequence public.view_events_id_seq to anon, authenticated, service_role;

grant select, insert, update, delete on public.posts, public.tags, public.post_tags,
  public.comments, public.post_slug_redirects, public.mcp_oauth_clients to authenticated;
grant select, insert, update on public.site_settings, public.newsletter_subscribers to authenticated;
grant select, insert on public.view_events, public.post_revisions, public.admin_audit_logs to authenticated;
grant select, update on public.mcp_oauth_tokens to authenticated;
grant select on public.admin_profiles, public.mcp_oauth_audit_logs to authenticated;
grant execute on function public.is_admin(uuid) to authenticated, service_role;

grant select, insert, update, delete on public.admin_profiles, public.posts, public.tags,
  public.post_tags, public.post_slug_redirects, public.site_settings, public.comments,
  public.post_revisions, public.view_events, public.newsletter_subscribers, public.admin_audit_logs,
  public.mcp_oauth_clients, public.mcp_oauth_tokens, public.mcp_oauth_authorization_codes,
  public.mcp_oauth_audit_logs to service_role;
