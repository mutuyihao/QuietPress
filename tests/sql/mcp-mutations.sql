BEGIN;
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role','service_role',true);
DO $$
DECLARE
  owner_id uuid := (SELECT user_id FROM public.admin_profiles LIMIT 1);
  post_id uuid := gen_random_uuid();
  tag_id uuid := gen_random_uuid();
  comment_id uuid := gen_random_uuid();
  original jsonb;
  archived jsonb;
  publish jsonb := jsonb_build_object('action','publish_post','id',post_id);
  command jsonb;
  receipt jsonb;
  stamp timestamptz;
BEGIN
  IF has_function_privilege('anon','public.quietpress_mcp_mutation(uuid,text,text,jsonb)','EXECUTE')
    OR has_function_privilege('authenticated','public.quietpress_mcp_mutation(uuid,text,text,jsonb)','EXECUTE')
    OR has_table_privilege('authenticated','public.mcp_mutations','SELECT')
    OR has_function_privilege('anon','public.quietpress_mcp_analytics()','EXECUTE') THEN
    RAISE EXCEPTION 'MCP RPCs or receipts available outside service scope';
  END IF;
  INSERT INTO public.posts(id,title,slug,content_markdown,status,published_at) VALUES(post_id,'Test',post_id::text,'Body','archived','2020-01-01Z');
  original := public.quietpress_mcp_mutation(owner_id,repeat('a',64),repeat('1',64),publish);
  SELECT published_at INTO stamp FROM public.posts WHERE id=post_id;
  IF original->>'replayed' IS DISTINCT FROM 'false' OR original->>'content_version' IS NULL OR stamp<='2020-01-01Z' THEN RAISE EXCEPTION 'Missing publication result'; END IF;
  archived := public.quietpress_mcp_mutation(owner_id,repeat('b',64),repeat('2',64),
    jsonb_build_object('action','archive_post','id',post_id,'expected_version',original->>'content_version'));
  receipt := public.quietpress_mcp_mutation(owner_id,repeat('a',64),repeat('1',64),publish);
  IF receipt IS DISTINCT FROM (original || '{"replayed":true}'::jsonb) OR
     NOT EXISTS(SELECT 1 FROM public.posts WHERE id=post_id AND status='archived' AND content_version=archived->>'content_version') THEN
    RAISE EXCEPTION 'A retry republished an archived article';
  END IF;
  IF public.quietpress_mcp_mutation(owner_id,repeat('a',64),repeat('2',64),publish)->>'code' IS DISTINCT FROM 'REQUEST_ID_REUSED' THEN
    RAISE EXCEPTION 'Accepted a different payload';
  END IF;
  command := jsonb_build_object('action','delete_post','id',post_id,'expected_version',original->>'content_version');
  IF public.quietpress_mcp_mutation(owner_id,repeat('c',64),repeat('3',64),command)->>'code' IS DISTINCT FROM 'POST_CONFLICT' THEN
    RAISE EXCEPTION 'Accepted stale deletion';
  END IF;
  command := '{"action":"update_site_settings","patch":{"site_name":"One","comments_enabled":false,"base_url":null}}';
  PERFORM public.quietpress_mcp_mutation(owner_id,repeat('d',64),repeat('4',64),command);
  UPDATE public.site_settings SET site_name='Two' WHERE id='main';
  PERFORM public.quietpress_mcp_mutation(owner_id,repeat('d',64),repeat('4',64),command);
  IF NOT EXISTS(SELECT 1 FROM public.site_settings WHERE site_name='Two' AND NOT comments_enabled AND base_url IS NULL) THEN RAISE EXCEPTION 'Settings replay lost newer edits'; END IF;
  INSERT INTO public.tags(id,name,slug) VALUES(tag_id,tag_id::text,tag_id::text);
  INSERT INTO public.comments(id,post_id,content) VALUES(comment_id,post_id,'Comment');
  IF (public.quietpress_mcp_analytics()->>'comments')::bigint < 1 THEN RAISE EXCEPTION 'Missing comment count'; END IF;
  receipt:=public.quietpress_mcp_mutation(owner_id,repeat('e',64),repeat('5',64),jsonb_build_object('action','delete_tag','id',tag_id));
  IF receipt->>'slug' IS DISTINCT FROM tag_id::text THEN RAISE EXCEPTION 'Tag deletion lost slug'; END IF;
  receipt:=public.quietpress_mcp_mutation(owner_id,repeat('f',64),repeat('6',64),jsonb_build_object('action','delete_comment','id',comment_id));
  IF receipt->>'slug' IS DISTINCT FROM post_id::text THEN RAISE EXCEPTION 'Comment deletion lost slug'; END IF;
  command := jsonb_build_object('action','delete_post','id',post_id,'expected_version',archived->>'content_version');
  PERFORM public.quietpress_mcp_mutation(owner_id,repeat('0',64),repeat('7',64),command);
  receipt := public.quietpress_mcp_mutation(owner_id,repeat('0',64),repeat('7',64),command);
  IF receipt->>'replayed' IS DISTINCT FROM 'true' OR EXISTS(SELECT 1 FROM public.posts WHERE id=post_id) THEN RAISE EXCEPTION 'Deletion did not replay'; END IF;
END;
$$;
ROLLBACK;
