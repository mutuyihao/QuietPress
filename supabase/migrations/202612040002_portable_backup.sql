-- A self-contained content backup deliberately excludes authentication and OAuth secrets.
CREATE OR REPLACE FUNCTION public.quietpress_export_backup()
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
    'view_events', (SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) FROM (SELECT * FROM public.view_events LIMIT 50001) r)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.quietpress_restore_backup(payload jsonb, editor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR editor_id IS DISTINCT FROM auth.uid() OR NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501';
  END IF;
  LOCK TABLE public.posts,public.tags,public.post_tags,public.comments,public.post_revisions,public.post_slug_redirects,public.newsletter_subscribers,public.view_events IN EXCLUSIVE MODE;
  IF EXISTS(SELECT 1 FROM public.posts) OR EXISTS(SELECT 1 FROM public.tags) OR EXISTS(SELECT 1 FROM public.post_tags) OR EXISTS(SELECT 1 FROM public.comments) OR EXISTS(SELECT 1 FROM public.post_revisions) OR EXISTS(SELECT 1 FROM public.post_slug_redirects) OR EXISTS(SELECT 1 FROM public.newsletter_subscribers) OR EXISTS(SELECT 1 FROM public.view_events) THEN RAISE EXCEPTION 'Backup restore requires an empty site'; END IF;
  UPDATE public.site_settings s SET site_name=r.site_name, site_description=r.site_description, author_name=r.author_name, default_og_image_url=r.default_og_image_url, comments_enabled=r.comments_enabled, image_upload_max_size_mb=r.image_upload_max_size_mb, image_compression_enabled=r.image_compression_enabled, image_compression_quality=r.image_compression_quality, image_max_width=r.image_max_width, image_max_height=r.image_max_height, social_links=r.social_links, about_content=r.about_content FROM jsonb_populate_record(NULL::public.site_settings,payload->'settings') r WHERE s.id='main';
  INSERT INTO public.tags(id,name,slug,created_at) SELECT r.id,r.name,r.slug,r.created_at FROM jsonb_populate_recordset(NULL::public.tags,payload->'tags') r;
  INSERT INTO public.posts(id,title,slug,excerpt,content_markdown,cover_image_url,status,seo_title,seo_description,canonical_url,noindex,reading_time_minutes,views_count,published_at,created_at,updated_at,author_id) SELECT r.id,r.title,r.slug,r.excerpt,r.content_markdown,r.cover_image_url,r.status,r.seo_title,r.seo_description,r.canonical_url,r.noindex,r.reading_time_minutes,r.views_count,r.published_at,r.created_at,r.updated_at,editor_id FROM jsonb_populate_recordset(NULL::public.posts,payload->'posts') r;
  INSERT INTO public.post_tags(post_id,tag_id) SELECT r.post_id,r.tag_id FROM jsonb_populate_recordset(NULL::public.post_tags,payload->'post_tags') r;
  INSERT INTO public.comments(id,post_id,parent_id,author_name,author_email,author_website,content,status,ip_hash,created_at) SELECT r.id,r.post_id,NULL,r.author_name,r.author_email,r.author_website,r.content,r.status,r.ip_hash,r.created_at FROM jsonb_populate_recordset(NULL::public.comments,payload->'comments') r;
  INSERT INTO public.post_revisions(id,post_id,title,content_markdown,excerpt,created_at,created_by) SELECT r.id,r.post_id,r.title,r.content_markdown,r.excerpt,r.created_at,editor_id FROM jsonb_populate_recordset(NULL::public.post_revisions,payload->'post_revisions') r ORDER BY r.created_at,r.id;
  INSERT INTO public.post_slug_redirects(id,post_id,slug,created_at) SELECT r.id,r.post_id,r.slug,r.created_at FROM jsonb_populate_recordset(NULL::public.post_slug_redirects,payload->'post_slug_redirects') r;
  INSERT INTO public.newsletter_subscribers(id,email,status,created_at,updated_at) SELECT r.id,r.email,r.status,r.created_at,r.updated_at FROM jsonb_populate_recordset(NULL::public.newsletter_subscribers,payload->'newsletter_subscribers') r;
  INSERT INTO public.view_events(post_id,viewed_at) SELECT r.post_id,r.viewed_at FROM jsonb_populate_recordset(NULL::public.view_events,payload->'view_events') r;
  UPDATE public.comments c SET parent_id=r.parent_id FROM jsonb_populate_recordset(NULL::public.comments,payload->'comments') r WHERE c.id=r.id AND r.parent_id IS NOT NULL;
  RETURN jsonb_build_object('posts',jsonb_array_length(payload->'posts'),'tags',jsonb_array_length(payload->'tags'),'post_tags',jsonb_array_length(payload->'post_tags'),'comments',jsonb_array_length(payload->'comments'),'post_revisions',jsonb_array_length(payload->'post_revisions'),'post_slug_redirects',jsonb_array_length(payload->'post_slug_redirects'),'newsletter_subscribers',jsonb_array_length(payload->'newsletter_subscribers'),'view_events',jsonb_array_length(payload->'view_events'));
END;
$$;
REVOKE ALL ON FUNCTION public.quietpress_export_backup() FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.quietpress_restore_backup(jsonb,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.quietpress_export_backup() TO authenticated;
GRANT EXECUTE ON FUNCTION public.quietpress_restore_backup(jsonb,uuid) TO authenticated;
