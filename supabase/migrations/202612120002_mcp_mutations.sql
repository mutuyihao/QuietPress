-- Deployment-local receipts. Store no bearer tokens, article bodies or settings.
CREATE TABLE public.mcp_mutations (
  editor_id uuid NOT NULL, operation_id text NOT NULL CHECK(operation_id ~ '^[0-9a-f]{64}$'),
  request_hash text NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(editor_id,operation_id)
);
ALTER TABLE public.mcp_mutations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mcp_mutations FROM public,anon,authenticated,service_role;

CREATE FUNCTION public.quietpress_mcp_mutation(editor_id uuid, operation_id text, request_hash text, command jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  prior public.mcp_mutations;
  action_name text := command->>'action';
  target uuid := (command->>'id')::uuid;
  expected text := command->>'expected_version';
  previous public.posts;
  saved_slug text;
  saved_version text;
  response jsonb;
  patch jsonb := command->'patch';
BEGIN
  PERFORM public.quietpress_check_import_editor(editor_id);
  -- ON CONFLICT serializes identical client keys even when the first request
  -- has not committed yet. No target row is touched by a replay.
  INSERT INTO public.mcp_mutations(editor_id,operation_id,request_hash)
    VALUES(editor_id,operation_id,request_hash) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    SELECT * INTO STRICT prior FROM public.mcp_mutations m
      WHERE m.editor_id=quietpress_mcp_mutation.editor_id AND m.operation_id=quietpress_mcp_mutation.operation_id;
    IF prior.request_hash<>request_hash THEN RETURN jsonb_build_object('code','REQUEST_ID_REUSED'); END IF;
    IF prior.result IS NULL THEN RAISE EXCEPTION 'Incomplete MCP receipt'; END IF;
    RETURN prior.result || jsonb_build_object('replayed',true);
  END IF;

  IF action_name IN ('publish_post','archive_post','delete_post') THEN
    SELECT * INTO previous FROM public.posts WHERE id=target FOR UPDATE;
    IF NOT FOUND THEN
      response := jsonb_build_object('code','POST_NOT_FOUND');
    ELSIF expected IS NOT NULL AND expected<>previous.content_version THEN
      response := jsonb_build_object('code','POST_CONFLICT');
    ELSIF action_name='delete_post' THEN
      DELETE FROM public.posts WHERE id=target RETURNING slug INTO STRICT saved_slug;
    ELSE
      PERFORM public.quietpress_update_post_status_rows(ARRAY[target],
        CASE WHEN action_name='publish_post' THEN 'published' ELSE 'archived' END,'{}'::jsonb);
      SELECT slug,content_version INTO STRICT saved_slug,saved_version FROM public.posts WHERE id=target;
    END IF;
  ELSIF action_name='delete_tag' THEN
    DELETE FROM public.tags WHERE id=target RETURNING slug INTO saved_slug;
  ELSIF action_name='delete_comment' THEN
    DELETE FROM public.comments c USING public.posts p WHERE c.id=target AND c.post_id=p.id
      RETURNING p.slug INTO saved_slug;
  ELSIF action_name='update_site_settings' THEN
    IF jsonb_typeof(patch) IS DISTINCT FROM 'object' OR patch='{}'::jsonb THEN RAISE EXCEPTION 'Settings required'; END IF;
    UPDATE public.site_settings s SET
      (site_name,site_description,base_url,author_name,default_og_image_url,comments_enabled,
       image_upload_max_size_mb,image_compression_enabled,image_compression_quality,
       image_max_width,image_max_height,about_content,social_links) =
      (SELECT f.site_name,f.site_description,f.base_url,f.author_name,f.default_og_image_url,f.comments_enabled,
        f.image_upload_max_size_mb,f.image_compression_enabled,f.image_compression_quality,
        f.image_max_width,f.image_max_height,f.about_content,f.social_links FROM jsonb_populate_record(s,patch) f),
      updated_at=statement_timestamp() WHERE s.id='main';
    IF NOT FOUND THEN RAISE EXCEPTION 'Site settings not initialized'; END IF;
  ELSE
    RAISE EXCEPTION 'Invalid MCP operation' USING ERRCODE='22023';
  END IF;
  response := coalesce(response,jsonb_build_object('slug',saved_slug,'content_version',saved_version));
  UPDATE public.mcp_mutations m SET result=response
    WHERE m.editor_id=quietpress_mcp_mutation.editor_id AND m.operation_id=quietpress_mcp_mutation.operation_id;
  RETURN response || jsonb_build_object('replayed',false);
END;
$$;
REVOKE ALL ON FUNCTION public.quietpress_mcp_mutation(uuid,text,text,jsonb) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.quietpress_mcp_mutation(uuid,text,text,jsonb) TO service_role;

-- Aggregate before PostgREST applies its result-row limit.
CREATE FUNCTION public.quietpress_mcp_analytics()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT to_jsonb(p) || to_jsonb(c) FROM
    (SELECT count(*) AS posts, count(*) FILTER(WHERE status='published') AS published,
     count(*) FILTER(WHERE status='draft') AS draft, count(*) FILTER(WHERE status='scheduled') AS scheduled,
     count(*) FILTER(WHERE status='archived') AS archived,coalesce(sum(views_count),0) AS total_views FROM public.posts) p
    CROSS JOIN
    (SELECT count(*) AS comments, count(*) FILTER(WHERE status='approved') AS approved,
     count(*) FILTER(WHERE status='pending') AS pending,count(*) FILTER(WHERE status='spam') AS spam FROM public.comments) c;
$$;
REVOKE ALL ON FUNCTION public.quietpress_mcp_analytics() FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.quietpress_mcp_analytics() TO service_role;
