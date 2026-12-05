begin;
do $$
declare
  owner_id uuid := (select user_id from public.admin_profiles limit 1);
  article uuid := gen_random_uuid();
  tag_id uuid := gen_random_uuid();
  marker text := gen_random_uuid()::text;
  body text := repeat('Full body stays available only to detail readers. ', 1000);
  result jsonb;
  item jsonb;
  tag jsonb;
begin
  if owner_id is null then raise exception 'Test fixture requires an installed admin'; end if;
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  insert into public.posts(id,title,slug,content_markdown,author_id,cover_image_url,seo_title)
    values(article,marker,marker,body,owner_id,'https://example.test/cover.png','SEO title');
  insert into public.tags(id,name,slug) values(tag_id,'Summary label',marker);
  insert into public.post_tags(post_id,tag_id) values(article,tag_id);
  result := public.quietpress_admin_posts(marker,'all',1,50);
  item := result->'items'->0;
  tag := item->'post_tags'->0->'tags';
  if (result->>'total')::integer <> 1 or item->>'id' <> article::text
     or item ?| array['content_markdown','cover_image_url','seo_title','seo_description','canonical_url','noindex','author_id']
     or (select count(*) from jsonb_object_keys(item)) <> 12
     or item->>'content_version' is null then
    raise exception 'Admin RPC must return only the summary projection';
  end if;
  if (select array_agg(key order by key) from jsonb_object_keys(tag) key) <> array['id','name','slug'] then
    raise exception 'Summary tags must omit detail metadata';
  end if;
  if (select content_markdown from public.posts where id=article) <> body then
    raise exception 'Summary queries must not modify stored article bodies';
  end if;
  if has_function_privilege('anon','public.quietpress_admin_posts(text,text,integer,integer)','EXECUTE') then
    raise exception 'Summary projection must not change admin RPC permissions';
  end if;
end;
$$;
rollback;
