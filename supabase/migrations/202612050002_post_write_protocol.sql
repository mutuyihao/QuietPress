-- Optimistic editor writes and durable retry receipts. Existing migrations stay immutable.
ALTER TABLE public.posts ADD COLUMN content_version text NOT NULL DEFAULT (gen_random_uuid()::text);

CREATE TABLE public.post_write_operations (
  editor_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_hash text NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'),
  post_id uuid NOT NULL,
  attempt_token uuid NOT NULL,
  state text NOT NULL CHECK(state IN ('pending','committed','conflict','not_found')),
  result_version text,
  result_slug text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(editor_id,request_id)
);
-- No cascading post FK: deleting an article must not make an old create retry recreate it.
ALTER TABLE public.post_write_operations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.post_write_operations FROM public,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.post_write_operations TO authenticated,service_role;
CREATE POLICY post_write_owner ON public.post_write_operations
  FOR ALL TO authenticated
  USING(editor_id=auth.uid() AND public.is_admin(auth.uid()))
  WITH CHECK(editor_id=auth.uid() AND public.is_admin(auth.uid()));

DROP TRIGGER IF EXISTS posts_set_updated_at ON public.posts;
CREATE FUNCTION public.quietpress_post_content_version()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF ROW(NEW.title,NEW.slug,NEW.excerpt,NEW.content_markdown,NEW.cover_image_url,
         NEW.status,NEW.seo_title,NEW.seo_description,NEW.canonical_url,NEW.noindex,
         NEW.reading_time_minutes,NEW.published_at,NEW.author_id)
     IS DISTINCT FROM
     ROW(OLD.title,OLD.slug,OLD.excerpt,OLD.content_markdown,OLD.cover_image_url,
         OLD.status,OLD.seo_title,OLD.seo_description,OLD.canonical_url,OLD.noindex,
         OLD.reading_time_minutes,OLD.published_at,OLD.author_id) THEN
    NEW.content_version := gen_random_uuid()::text;
    IF NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
      NEW.updated_at := statement_timestamp();
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER posts_content_version BEFORE UPDATE ON public.posts
  FOR EACH ROW EXECUTE FUNCTION public.quietpress_post_content_version();

CREATE FUNCTION public.quietpress_tagged_post_version()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN
    UPDATE public.posts SET content_version=gen_random_uuid()::text WHERE id=OLD.post_id;
  END IF;
  IF TG_OP<>'DELETE' THEN
    UPDATE public.posts SET content_version=gen_random_uuid()::text WHERE id=NEW.post_id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER post_tags_content_version AFTER INSERT OR UPDATE OR DELETE ON public.post_tags
  FOR EACH ROW EXECUTE FUNCTION public.quietpress_tagged_post_version();

CREATE FUNCTION public.quietpress_save_post_v2(
  post_id uuid, post_fields jsonb, tag_ids uuid[], editor_id uuid, is_new boolean,
  request_id uuid, request_hash text, expected_version text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  previous public.posts;
  saved public.posts;
  operation public.post_write_operations;
  attempt uuid := gen_random_uuid();
  outcome text;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.admin_profiles a WHERE a.user_id=editor_id)
     OR (current_user<>'service_role' AND editor_id IS DISTINCT FROM auth.uid()) THEN
    RAISE EXCEPTION 'Administrator required' USING ERRCODE='42501';
  END IF;
  IF post_id IS NULL OR request_id IS NULL OR request_hash IS NULL
     OR request_hash !~ '^[0-9a-f]{64}$' OR is_new IS NULL
     OR jsonb_typeof(post_fields) IS DISTINCT FROM 'object'
     OR (is_new AND (post_id<>request_id OR expected_version IS NOT NULL))
     OR (NOT is_new AND (expected_version IS NULL OR expected_version !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')) THEN
    RAISE EXCEPTION 'Invalid post write protocol' USING ERRCODE='22023';
  END IF;

  IF is_new THEN
    outcome := 'pending';
  ELSE
    SELECT * INTO previous FROM public.posts p WHERE p.id=post_id FOR UPDATE;
    outcome := CASE WHEN previous.id IS NULL THEN 'not_found'
                    WHEN previous.content_version<>expected_version THEN 'conflict'
                    ELSE 'pending' END;
  END IF;
  INSERT INTO public.post_write_operations(editor_id,request_id,request_hash,post_id,attempt_token,state)
    VALUES(editor_id,request_id,request_hash,post_id,attempt,outcome)
    ON CONFLICT ON CONSTRAINT post_write_operations_pkey DO NOTHING;
  SELECT * INTO STRICT operation FROM public.post_write_operations o
    WHERE o.editor_id=quietpress_save_post_v2.editor_id AND o.request_id=quietpress_save_post_v2.request_id FOR UPDATE;
  IF operation.request_hash<>request_hash THEN
    RETURN jsonb_build_object('ok',false,'code','REQUEST_ID_REUSED');
  END IF;
  IF operation.state='conflict' THEN RETURN jsonb_build_object('ok',false,'code','POST_CONFLICT'); END IF;
  IF operation.state='not_found' THEN RETURN jsonb_build_object('ok',false,'code','POST_NOT_FOUND'); END IF;
  IF operation.state='committed' THEN
    RETURN jsonb_build_object('ok',true,'postId',operation.post_id,'slug',operation.result_slug,
      'contentVersion',operation.result_version,'replayed',true);
  END IF;
  IF operation.attempt_token<>attempt THEN RAISE EXCEPTION 'Incomplete post write receipt'; END IF;

  IF is_new THEN
    saved := jsonb_populate_record(NULL::public.posts,post_fields);
    INSERT INTO public.posts(id,title,slug,excerpt,content_markdown,cover_image_url,status,
      seo_title,seo_description,canonical_url,noindex,reading_time_minutes,published_at,author_id)
    VALUES(post_id,saved.title,saved.slug,saved.excerpt,saved.content_markdown,saved.cover_image_url,
      coalesce(saved.status,'draft'),saved.seo_title,saved.seo_description,saved.canonical_url,
      coalesce(saved.noindex,false),coalesce(saved.reading_time_minutes,1),
      CASE WHEN saved.status='published' THEN statement_timestamp() ELSE saved.published_at END,editor_id);
  ELSE
    saved := jsonb_populate_record(previous,post_fields);
    IF saved.slug IS DISTINCT FROM previous.slug THEN
      INSERT INTO public.post_slug_redirects(slug,post_id) VALUES(previous.slug,previous.id) ON CONFLICT(slug) DO NOTHING;
    END IF;
    UPDATE public.posts p SET title=saved.title,slug=saved.slug,excerpt=saved.excerpt,
      content_markdown=saved.content_markdown,cover_image_url=saved.cover_image_url,status=saved.status,
      seo_title=saved.seo_title,seo_description=saved.seo_description,canonical_url=saved.canonical_url,
      noindex=saved.noindex,reading_time_minutes=saved.reading_time_minutes,
      published_at=CASE WHEN saved.status='published' AND (previous.status<>'published' OR previous.published_at IS NULL)
                         THEN statement_timestamp()
                        WHEN post_fields ? 'published_at' THEN saved.published_at ELSE previous.published_at END,
      updated_at=statement_timestamp()
    WHERE p.id=post_id;
  END IF;
  IF tag_ids IS NOT NULL THEN
    DELETE FROM public.post_tags t WHERE t.post_id=quietpress_save_post_v2.post_id;
    INSERT INTO public.post_tags(post_id,tag_id)
      SELECT quietpress_save_post_v2.post_id,id FROM (SELECT DISTINCT unnest(tag_ids) AS id) tags;
  END IF;
  SELECT * INTO STRICT saved FROM public.posts p WHERE p.id=post_id;
  INSERT INTO public.post_revisions(post_id,title,content_markdown,excerpt,created_by)
    VALUES(post_id,saved.title,saved.content_markdown,saved.excerpt,editor_id);
  UPDATE public.post_write_operations o SET state='committed',result_version=saved.content_version,result_slug=saved.slug
    WHERE o.editor_id=quietpress_save_post_v2.editor_id AND o.request_id=quietpress_save_post_v2.request_id;
  RETURN jsonb_build_object('ok',true,'postId',post_id,'slug',saved.slug,
    'contentVersion',saved.content_version,'replayed',false);
END;
$$;
REVOKE ALL ON FUNCTION public.quietpress_save_post_v2(uuid,jsonb,uuid[],uuid,boolean,uuid,text,text) FROM public,anon;
GRANT EXECUTE ON FUNCTION public.quietpress_save_post_v2(uuid,jsonb,uuid[],uuid,boolean,uuid,text,text) TO authenticated,service_role;

-- A retry can inspect the original result before resolving mutable tags or slugs.
CREATE FUNCTION public.quietpress_post_write_receipt(editor_id uuid,request_id uuid,request_hash text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE operation public.post_write_operations;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.admin_profiles a WHERE a.user_id=editor_id)
     OR (current_user<>'service_role' AND editor_id IS DISTINCT FROM auth.uid()) THEN
    RAISE EXCEPTION 'Administrator required' USING ERRCODE='42501';
  END IF;
  IF request_id IS NULL OR request_hash IS NULL OR request_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid post write receipt request' USING ERRCODE='22023';
  END IF;
  SELECT * INTO operation FROM public.post_write_operations o
    WHERE o.editor_id=quietpress_post_write_receipt.editor_id AND o.request_id=quietpress_post_write_receipt.request_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF operation.request_hash<>request_hash THEN RETURN jsonb_build_object('ok',false,'code','REQUEST_ID_REUSED'); END IF;
  IF operation.state='conflict' THEN RETURN jsonb_build_object('ok',false,'code','POST_CONFLICT'); END IF;
  IF operation.state='not_found' THEN RETURN jsonb_build_object('ok',false,'code','POST_NOT_FOUND'); END IF;
  IF operation.state<>'committed' OR operation.result_version IS NULL OR operation.result_slug IS NULL THEN
    RAISE EXCEPTION 'Incomplete post write receipt';
  END IF;
  RETURN jsonb_build_object('ok',true,'postId',operation.post_id,'slug',operation.result_slug,
    'contentVersion',operation.result_version,'replayed',true);
END;
$$;
REVOKE ALL ON FUNCTION public.quietpress_post_write_receipt(uuid,uuid,text) FROM public,anon;
GRANT EXECUTE ON FUNCTION public.quietpress_post_write_receipt(uuid,uuid,text) TO authenticated,service_role;
