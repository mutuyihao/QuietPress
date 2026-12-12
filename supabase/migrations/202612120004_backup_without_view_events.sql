-- Explicit opt-in. Do not materialize the event log and then discard it.
-- The post rows still contain their independent cumulative views_count.
CREATE OR REPLACE FUNCTION public.quietpress_export_backup_without_view_events()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.is_admin(auth.uid()) THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object(
    'settings', (SELECT to_jsonb(s) FROM public.site_settings s WHERE id='main'),
    'posts', (SELECT coalesce(jsonb_agg(to_jsonb(r) - 'author_id'),'[]'::jsonb) FROM (SELECT * FROM public.posts LIMIT 50001) r),
    'tags', (SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) FROM (SELECT * FROM public.tags LIMIT 50001) r),
    'post_tags', (SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) FROM (SELECT * FROM public.post_tags LIMIT 50001) r),
    'comments', (SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) FROM (SELECT * FROM public.comments LIMIT 50001) r),
    'post_revisions', (SELECT coalesce(jsonb_agg(to_jsonb(r) - 'created_by'),'[]'::jsonb) FROM (SELECT * FROM public.post_revisions LIMIT 50001) r),
    'post_slug_redirects', (SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) FROM (SELECT * FROM public.post_slug_redirects LIMIT 50001) r),
    'newsletter_subscribers', (SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) FROM (SELECT * FROM public.newsletter_subscribers LIMIT 50001) r),
    'view_events', '[]'::jsonb,
    'view_events_omitted', true
  );
END;
$$;
REVOKE ALL ON FUNCTION public.quietpress_export_backup_without_view_events() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.quietpress_export_backup_without_view_events() TO authenticated;
