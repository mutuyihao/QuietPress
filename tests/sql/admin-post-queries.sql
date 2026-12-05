begin;
do $$
declare
  owner_id uuid := (select user_id from public.admin_profiles limit 1);
  marker text := gen_random_uuid()::text;
  article_ids uuid[] := '{}';
  article_id uuid;
  first_tag uuid := gen_random_uuid();
  second_tag uuid := gen_random_uuid();
  result jsonb;
  second_page jsonb;
  summary jsonb;
  ids_on_pages uuid[] := '{}';
  original_count bigint;
  original_views bigint;
  original_drafts bigint;
  expected_rank jsonb;
  i integer;
  p integer;
begin
  if owner_id is null then raise exception 'Test fixture requires an installed admin'; end if;
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  select count(*), coalesce(sum(views_count),0), count(*) filter (where status='draft')
    into original_count, original_views, original_drafts from public.posts;
  for i in 0..150 loop
    article_id := gen_random_uuid();
    article_ids := array_append(article_ids, article_id);
    insert into public.posts(id,title,slug,excerpt,content_markdown,status,views_count,updated_at,author_id)
    values(article_id, marker || ' Article ' || i, marker || '-' || i,
      case when i=10 then marker || ' Needle excerpt' else null end,
      'Only-in-body',
      (array['draft','scheduled','published','archived'])[1+i%4],
      1000-i, '2020-01-01T00:00:00Z', owner_id);
  end loop;
  update public.posts set title=marker || ' Needle title' where id=article_ids[1];
  update public.posts set title=marker || ' 100%_done\vault, "quoted"' where id=article_ids[12];
  -- Reset the entire fixture to equal timestamps to exercise the stable ID tiebreak.
  update public.posts set updated_at='2020-01-01T00:00:00Z' where id=any(article_ids);
  insert into public.tags(id,name,slug) values
    (first_tag,marker || ' Rare label A',marker || '-a'),
    (second_tag,marker || ' Rare label B',marker || '-b');
  insert into public.post_tags(post_id,tag_id) values
    (article_ids[2],first_tag),(article_ids[2],second_tag),
    (article_ids[3],first_tag),(article_ids[6],second_tag);

  for p in 1..4 loop
    result := public.quietpress_admin_posts(marker,'all',p,50);
    if (result->>'total')::int <> 151
       or result->'statusCounts' <> '{"all":151,"draft":38,"scheduled":38,"published":38,"archived":37}'::jsonb
       or jsonb_array_length(result->'items') <> (case when p=4 then 1 else 50 end) then
      raise exception 'Full-library pagination or status counts are wrong: %', result;
    end if;
    ids_on_pages := ids_on_pages || array(select (item->>'id')::uuid from jsonb_array_elements(result->'items') item);
  end loop;
  if cardinality(ids_on_pages) <> 151 or (select count(distinct id) from unnest(ids_on_pages) id) <> 151 then
    raise exception 'Equal-timestamp pagination duplicated or lost articles';
  end if;
  if ids_on_pages <> (select array_agg(id order by id desc) from unnest(article_ids) id) then
    raise exception 'Pagination must sort equal timestamps by descending ID';
  end if;

  result := public.quietpress_admin_posts(marker || ' Needle','all',1,50);
  if (result->>'total')::int <> 2 then raise exception 'Title/excerpt search missed a match'; end if;
  result := public.quietpress_admin_posts(marker || ' Rare label','scheduled',1,1);
  second_page := public.quietpress_admin_posts(marker || ' Rare label','scheduled',2,1);
  if (result->>'total')::int <> 2
     or result->'statusCounts' <> '{"all":3,"draft":0,"scheduled":2,"published":1,"archived":0}'::jsonb
     or result->'items'->0->>'id' = second_page->'items'->0->>'id' then
    raise exception 'Tag search duplicated posts or applied status filters to the tab counts';
  end if;
  result := public.quietpress_admin_posts(marker || ' Rare label','scheduled',99,1);
  if result->'items' <> '[]'::jsonb or (result->>'total')::int <> 2 then
    raise exception 'Empty pages must retain the full filtered total';
  end if;
  result := public.quietpress_admin_posts(marker || ' 100%_done\vault, "quoted"','all',1,50);
  if (result->>'total')::int <> 1 or result->'items'->0->>'id' <> article_ids[12]::text then
    raise exception 'Search wildcards and punctuation must be literal';
  end if;

  summary := public.get_admin_post_summary();
  select jsonb_agg(to_jsonb(r) - 'updated_at' order by r.views_count desc,r.updated_at desc,r.id desc)
    into expected_rank from (
      select id,title,slug,views_count,updated_at from public.posts
      order by views_count desc,updated_at desc,id desc limit 5
    ) r;
  if (summary->>'totalPosts')::bigint <> original_count+151
     or (summary->>'totalViews')::bigint <> original_views+139675
     or (summary->>'draftsCount')::bigint <> original_drafts+38
     or summary->'topPosts' <> expected_rank then
    raise exception 'Dashboard summary must cover the entire library and global top five';
  end if;

  begin
    perform public.quietpress_admin_posts(marker,'invalid',1,50);
    raise exception 'Invalid status unexpectedly succeeded';
  exception when invalid_parameter_value then null;
  end;
  if has_function_privilege('anon','public.quietpress_admin_posts(text,text,integer,integer)','EXECUTE') then
    raise exception 'Anonymous users must not have the admin-query grant';
  end if;
  perform set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  begin
    perform public.quietpress_admin_posts();
    raise exception 'Non-admin query unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub','',true);
  begin
    perform public.get_admin_post_summary();
    raise exception 'Anonymous summary unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;
end;
$$;
rollback;
