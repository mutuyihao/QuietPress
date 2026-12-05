BEGIN;
SET LOCAL ROLE service_role;
DO $$
DECLARE
  prefix text := gen_random_uuid()::text;
  a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); empty_tag uuid := gen_random_uuid(); private_tag uuid := gen_random_uuid();
  current_post uuid; winner uuid; best_a uuid; best_b uuid;
  fillers uuid[]; rows jsonb; result jsonb; counts jsonb;
  actual jsonb := '[]'; expected jsonb; page integer;
BEGIN
  current_post := (left(prefix,24)||lpad(to_hex(0),12,'0'))::uuid;
  winner := (left(prefix,24)||lpad(to_hex(2000),12,'0'))::uuid;
  best_a := (left(prefix,24)||lpad(to_hex(2001),12,'0'))::uuid;
  best_b := (left(prefix,24)||lpad(to_hex(2002),12,'0'))::uuid;
  INSERT INTO public.tags(id,name,slug) VALUES(a,'Contract A',prefix||'-a'),(b,'Contract B',prefix||'-b'),(empty_tag,'Contract empty',prefix||'-empty'),(private_tag,'Contract private',prefix||'-private');
  INSERT INTO public.tags(name,slug) SELECT 'Empty group '||n,prefix||'-zero-'||n FROM generate_series(1,1001) n;
  INSERT INTO public.posts(id,title,slug,content_markdown,status,published_at) VALUES(current_post,'Current',current_post::text,'Body','published','2023-01-01');
  INSERT INTO public.post_tags(post_id,tag_id) VALUES(current_post,a),(current_post,b);
  SELECT array_agg((left(prefix,24)||lpad(to_hex(n),12,'0'))::uuid) INTO fillers FROM generate_series(1,1105) n;
  INSERT INTO public.posts(id,title,slug,content_markdown,status,published_at)
    SELECT id,'Filler',id::text,'Body','published','2022-01-01' FROM unnest(fillers) id;
  INSERT INTO public.post_tags(post_id,tag_id) SELECT id,a FROM unnest(fillers) id;
  INSERT INTO public.posts(id,title,slug,content_markdown,status,published_at) VALUES
    (winner,'Strongest',winner::text,'Body','published','2020-01-01'),
    (best_a,'Latest A',best_a::text,'Body','published','2024-01-01'),
    (best_b,'Latest B',best_b::text,'Body','published','2025-01-01');
  INSERT INTO public.post_tags(post_id,tag_id) VALUES(winner,a),(winner,b),(best_a,a),(best_b,b);
  INSERT INTO public.post_tags(post_id,tag_id) VALUES(winner,a) ON CONFLICT DO NOTHING;
  WITH hidden AS (
    INSERT INTO public.posts(title,slug,content_markdown,status,published_at)
      VALUES('Draft',prefix||'-draft','Body','draft','2025-02-01'),('Future',prefix||'-future','Body','published','2099-01-01'),('Archived',prefix||'-archived','Body','archived','2025-03-01') RETURNING id
  ) INSERT INTO public.post_tags(post_id,tag_id) SELECT id,tag FROM hidden CROSS JOIN unnest(ARRAY[a,b,private_tag]) tag;

  rows := public.quietpress_related_posts(current_post,ARRAY[a,a,a,b],3);
  SELECT jsonb_agg(item->>'id') INTO actual FROM jsonb_array_elements(rows) item;
  IF actual IS DISTINCT FROM jsonb_build_array(winner,best_b,best_a) THEN RAISE EXCEPTION 'Global related ranking or duplicate-tag scoring is incorrect: %',actual; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(rows) item WHERE item ? 'content_markdown') THEN RAISE EXCEPTION 'Related read returned article bodies'; END IF;
  IF jsonb_array_length(rows->0->'post_tags')<>2 THEN RAISE EXCEPTION 'Related tags are incomplete'; END IF;
  IF public.quietpress_related_posts(current_post,ARRAY[]::uuid[],3)<>'[]'::jsonb THEN RAISE EXCEPTION 'Empty related tags should return no candidates'; END IF;
  counts := public.quietpress_public_tag_counts();
  IF (SELECT count(*) FROM jsonb_array_elements(counts) item WHERE item->>'slug' LIKE prefix||'-zero-%' AND (item->>'post_count')::int=0)<>1001 THEN RAISE EXCEPTION 'Tag groups above 1000 were truncated or lost zero counts'; END IF;
  IF (SELECT (item->>'post_count')::int FROM jsonb_array_elements(counts) item WHERE item->>'id'=a::text) IS DISTINCT FROM 1108
     OR (SELECT (item->>'post_count')::int FROM jsonb_array_elements(counts) item WHERE item->>'id'=b::text) IS DISTINCT FROM 3
     OR (SELECT (item->>'post_count')::int FROM jsonb_array_elements(counts) item WHERE item->>'id'=empty_tag::text) IS DISTINCT FROM 0
     OR (SELECT (item->>'post_count')::int FROM jsonb_array_elements(counts) item WHERE item->>'id'=private_tag::text) IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'Public tag counts lost zero/high-cardinality groups or included private articles';
  END IF;
  SELECT jsonb_agg(p.id ORDER BY p.published_at DESC,p.id DESC) INTO expected
    FROM public.posts p JOIN public.post_tags pt ON pt.post_id=p.id WHERE pt.tag_id=a AND p.status='published' AND p.published_at<=statement_timestamp();
  actual := '[]';
  FOR page IN 1..12 LOOP
    result := public.quietpress_posts_by_tag(ARRAY[prefix||'-a'],page,100);
    IF (result->>'total')::int<>1108 THEN RAISE EXCEPTION 'Incorrect tag pagination total'; END IF;
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(result->'items') item WHERE item ? 'content_markdown' OR jsonb_array_length(item->'post_tags')=0) THEN RAISE EXCEPTION 'Incorrect tag article projection'; END IF;
    SELECT actual||coalesce(jsonb_agg(item->>'id'),'[]') INTO actual FROM jsonb_array_elements(result->'items') item;
  END LOOP;
  IF actual<>expected OR jsonb_array_length(actual)<>1108 THEN RAISE EXCEPTION 'Tag pagination has omissions, duplicates or unstable ordering'; END IF;
  result := public.quietpress_posts_by_tag(ARRAY[prefix||'-a'],13,100);
  IF result->'items'<>'[]'::jsonb OR (result->>'total')::int<>1108 THEN RAISE EXCEPTION 'Out-of-range tag page lost its total'; END IF;
  result := public.quietpress_posts_by_tag(ARRAY[prefix||'-empty',prefix||'-a'],1,10);
  IF result->'items'<>'[]'::jsonb OR (result->>'total')::int<>0 THEN RAISE EXCEPTION 'Tag variant preference ignored an existing empty tag'; END IF;
  IF NOT has_function_privilege('anon','public.quietpress_related_posts(uuid,uuid[],integer)','EXECUTE')
     OR NOT has_function_privilege('anon','public.quietpress_public_tag_counts()','EXECUTE')
     OR NOT has_function_privilege('anon','public.quietpress_posts_by_tag(text[],integer,integer)','EXECUTE') THEN RAISE EXCEPTION 'Public read RPC grant missing'; END IF;
END;
$$;
ROLLBACK;
