BEGIN;
SET LOCAL ROLE service_role;
DO $$
DECLARE
  owner_id uuid := (SELECT user_id FROM public.admin_profiles LIMIT 1);
  article uuid := gen_random_uuid();
  label uuid := gen_random_uuid();
  request uuid;
  result jsonb;
  original jsonb;
  version text;
  changed_version text;
  fields jsonb;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'Test fixture requires an installed admin'; END IF;
  INSERT INTO public.tags(id,name,slug) VALUES(label,'Write protocol',label::text);
  fields := jsonb_build_object('title','Original','slug',article::text,'content_markdown','Body','status','published');
  IF public.quietpress_post_write_receipt(owner_id,article,repeat('a',64)) IS NOT NULL THEN RAISE EXCEPTION 'A new request already had a receipt'; END IF;
  original := public.quietpress_save_post_v2(article,fields,ARRAY[label],owner_id,true,article,repeat('a',64),NULL);
  IF original->>'ok'<>'true' OR original->>'replayed'<>'false' THEN RAISE EXCEPTION 'First write failed'; END IF;
  version := original->>'contentVersion';
  IF public.quietpress_post_write_receipt(owner_id,article,repeat('a',64))<>jsonb_set(original,'{replayed}','true') THEN RAISE EXCEPTION 'Receipt lookup lost the committed result'; END IF;
  IF public.quietpress_post_write_receipt(owner_id,article,repeat('b',64))->>'code'<>'REQUEST_ID_REUSED' THEN RAISE EXCEPTION 'Receipt lookup accepted another payload'; END IF;
  IF has_function_privilege('anon','public.quietpress_post_write_receipt(uuid,uuid,text)','EXECUTE') THEN RAISE EXCEPTION 'Public receipt access was granted'; END IF;
  BEGIN
    PERFORM public.quietpress_post_write_receipt(gen_random_uuid(),article,repeat('a',64));
    RAISE EXCEPTION 'A different editor read the receipt';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  result := public.quietpress_save_post_v2(article,fields,ARRAY[label],owner_id,true,article,repeat('a',64),NULL);
  IF result<>jsonb_set(original,'{replayed}','true') OR (SELECT count(*) FROM public.post_revisions WHERE post_id=article)<>1 THEN
    RAISE EXCEPTION 'Create replay changed content or result';
  END IF;
  result := public.quietpress_save_post_v2(article,fields,ARRAY[label],owner_id,true,article,repeat('b',64),NULL);
  IF result->>'code'<>'REQUEST_ID_REUSED' THEN RAISE EXCEPTION 'Different request content must be rejected'; END IF;

  UPDATE public.posts SET views_count=views_count+1 WHERE id=article;
  UPDATE public.posts SET updated_at='2026-01-01' WHERE id=article;
  IF (SELECT content_version FROM public.posts WHERE id=article)<>version THEN
    RAISE EXCEPTION 'A view or timestamp update changed the content version';
  END IF;
  result := public.quietpress_save_post_v2(article,'{"title":"Winner"}',NULL,owner_id,false,gen_random_uuid(),repeat('c',64),version);
  IF result->>'ok'<>'true' OR result->>'contentVersion'=version THEN RAISE EXCEPTION 'Editor version did not change'; END IF;
  changed_version := result->>'contentVersion';
  result := public.quietpress_save_post_v2(article,'{"title":"Stale","slug":"should-not-exist"}',ARRAY[label],owner_id,false,gen_random_uuid(),repeat('d',64),version);
  IF result->>'code'<>'POST_CONFLICT' OR (SELECT title FROM public.posts WHERE id=article)<>'Winner'
     OR EXISTS(SELECT 1 FROM public.post_slug_redirects WHERE post_id=article)
     OR (SELECT count(*) FROM public.post_revisions WHERE post_id=article)<>2 THEN
    RAISE EXCEPTION 'A stale edit changed article side effects';
  END IF;

  request := gen_random_uuid();
  BEGIN
    PERFORM public.quietpress_save_post_v2(article,'{"title":"Rollback","slug":"rollback-write"}',ARRAY[gen_random_uuid()],owner_id,false,request,repeat('e',64),changed_version);
    RAISE EXCEPTION 'Invalid tag should fail';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  IF EXISTS(SELECT 1 FROM public.post_write_operations WHERE request_id=request)
     OR EXISTS(SELECT 1 FROM public.post_slug_redirects WHERE post_id=article)
     OR (SELECT content_version FROM public.posts WHERE id=article)<>changed_version
     OR NOT EXISTS(SELECT 1 FROM public.post_tags WHERE post_id=article AND tag_id=label) THEN
    RAISE EXCEPTION 'Receipt or partial changes survived failed transaction';
  END IF;

  DELETE FROM public.post_tags WHERE post_id=article;
  IF (SELECT content_version FROM public.posts WHERE id=article)=changed_version THEN RAISE EXCEPTION 'Tag changes did not invalidate the version'; END IF;
  SELECT content_version INTO changed_version FROM public.posts WHERE id=article;
  UPDATE public.posts SET status='draft' WHERE id=article;
  IF (SELECT content_version FROM public.posts WHERE id=article)=changed_version THEN RAISE EXCEPTION 'Status changes did not invalidate the version'; END IF;
  DELETE FROM public.posts WHERE id=article;
  result := public.quietpress_save_post_v2(article,fields,ARRAY[label],owner_id,true,article,repeat('a',64),NULL);
  IF result<>jsonb_set(original,'{replayed}','true') OR EXISTS(SELECT 1 FROM public.posts WHERE id=article) THEN
    RAISE EXCEPTION 'A deleted article was recreated by an old retry';
  END IF;
  result := public.quietpress_save_post_v2(article,'{"title":"Gone"}',NULL,owner_id,false,gen_random_uuid(),repeat('f',64),changed_version);
  IF result->>'code'<>'POST_NOT_FOUND' THEN RAISE EXCEPTION 'Missing article not identified'; END IF;
END;
$$;
ROLLBACK;
