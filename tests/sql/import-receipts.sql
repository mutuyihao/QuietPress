BEGIN;
CREATE FUNCTION public.reject_import_receipt_contract() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.title='Reject receipt contract' THEN RAISE EXCEPTION 'fixture reject' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER reject_import_receipt_contract BEFORE INSERT ON public.posts FOR EACH ROW EXECUTE FUNCTION public.reject_import_receipt_contract();
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role','service_role',true);
DO $$
DECLARE
  owner_id uuid := (SELECT user_id FROM public.admin_profiles LIMIT 1);
  operation uuid := gen_random_uuid();
  attempt uuid := gen_random_uuid();
  source_slug text := gen_random_uuid()::text;
  failed_slug text := gen_random_uuid()::text;
  package jsonb;
  media jsonb := '{"uploaded":[{"originalUrl":"https://source.example/a.png","importedUrl":"https://target.example/a.png","path":"a.png"}],"failed":[],"skipped":[]}';
  original jsonb;
  result jsonb;
  failed_operation uuid;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'Test fixture requires an installed admin'; END IF;
  package := jsonb_build_object('meta',jsonb_build_object('app','quietpress','version',1),'settings',NULL,
    'tags',jsonb_build_array(jsonb_build_object('name','Receipt tag','slug',source_slug)),
    'posts',jsonb_build_array(jsonb_build_object('title','Receipt import','slug',source_slug,'content_markdown','Body','tag_slugs',jsonb_build_array(source_slug))));
  IF public.quietpress_import_receipt(owner_id,operation,repeat('a',64)) IS NOT NULL THEN RAISE EXCEPTION 'Unexpected initial receipt'; END IF;
  original := public.quietpress_import_v2(package,'{}',false,owner_id,operation,repeat('a',64),attempt,media,'local');
  IF original->>'replayed'<>'false' OR original#>>'{result,database,posts_created}'<>'1'
     OR original#>>'{result,database,tags_created}'<>'1' OR original#>'{result,media}'<>media
     OR original->>'attemptId'<>attempt::text THEN RAISE EXCEPTION 'Import receipt lost counts or media'; END IF;
  IF public.quietpress_import_receipt(owner_id,operation,repeat('a',64))<>jsonb_set(original,'{replayed}','true') THEN RAISE EXCEPTION 'Read receipt differs'; END IF;
  result := public.quietpress_import_v2(package,'{}',false,owner_id,operation,repeat('a',64),gen_random_uuid(),'{"uploaded":[],"failed":[],"skipped":[]}',NULL);
  IF result<>jsonb_set(original,'{replayed}','true') OR (SELECT count(*) FROM public.posts WHERE public.posts.slug=source_slug)<>1 THEN RAISE EXCEPTION 'Replay changed content or acknowledgement'; END IF;
  IF public.quietpress_import_v2(package,'{}',false,owner_id,operation,repeat('b',64),attempt,media,'local')->>'code'<>'IMPORT_REQUEST_REUSED' THEN RAISE EXCEPTION 'Hash reuse accepted'; END IF;
  IF public.quietpress_import_receipt(owner_id,operation,repeat('b',64))->>'code'<>'IMPORT_REQUEST_REUSED' THEN RAISE EXCEPTION 'Read hash reuse accepted'; END IF;
  IF has_function_privilege('anon','public.quietpress_import_receipt(uuid,uuid,text)','EXECUTE') THEN RAISE EXCEPTION 'Anonymous receipt access'; END IF;
  BEGIN
    PERFORM public.quietpress_import_receipt(gen_random_uuid(),operation,repeat('a',64));
    RAISE EXCEPTION 'Another editor read the receipt';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  result := public.quietpress_import_v2(package,jsonb_build_object('postConflicts',jsonb_build_object(source_slug,'duplicate')),false,owner_id,gen_random_uuid(),repeat('c',64),gen_random_uuid(),media,'local');
  IF result#>>'{result,database,posts_duplicated}'<>'1' OR result#>>'{result,database,tags_reused}'<>'1' THEN RAISE EXCEPTION 'Duplicate counts were not persisted'; END IF;

  -- A late constraint failure must roll back the claim, tags and every article.
  failed_operation := gen_random_uuid();
  BEGIN
    PERFORM public.quietpress_import_v2(jsonb_build_object('meta',jsonb_build_object('app','quietpress','version',1),
      'tags',jsonb_build_array(jsonb_build_object('name','Rolled back','slug',failed_slug)),
      'posts',jsonb_build_array(jsonb_build_object('title','Reject receipt contract','slug',failed_slug,'content_markdown','Body'))),
      '{}',false,owner_id,failed_operation,repeat('d',64),gen_random_uuid(),media,'local');
    RAISE EXCEPTION 'Expected constraint failure';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF public.quietpress_import_receipt(owner_id,failed_operation,repeat('d',64)) IS NOT NULL
     OR EXISTS(SELECT 1 FROM public.tags WHERE public.tags.slug=failed_slug) THEN RAISE EXCEPTION 'Failed transaction left receipt or tags'; END IF;
  DELETE FROM public.posts WHERE public.posts.slug=source_slug;
  IF public.quietpress_import_receipt(owner_id,operation,repeat('a',64))<>jsonb_set(original,'{replayed}','true') THEN RAISE EXCEPTION 'Deleting content removed its receipt'; END IF;
END;
$$;
ROLLBACK;
