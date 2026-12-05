begin;
set local role service_role;
do $$
declare
  owner_id uuid := (select user_id from public.admin_profiles limit 1);
  article uuid := gen_random_uuid();
  label uuid := gen_random_uuid();
begin
  if owner_id is null then raise exception 'Test fixture requires an installed admin'; end if;
  insert into public.tags(id,name,slug) values(label,'Contract test',label::text);
  perform public.quietpress_save_post(article,
    jsonb_build_object('title','First','slug',article::text,'content_markdown','Body','status','draft'),
    array[label],owner_id,true);
  begin
    perform public.quietpress_save_post(article,'{"title":"Wrong","slug":"qp-test-uncommitted"}',array[gen_random_uuid()],owner_id,false);
    raise exception 'An invalid tag must reject the entire save';
  exception when foreign_key_violation then null;
  end;
  if (select title from public.posts where id=article) <> 'First'
     or not exists(select 1 from public.post_tags where post_id=article and tag_id=label)
     or exists(select 1 from public.post_slug_redirects where post_id=article)
     or (select count(*) from public.post_revisions where post_id=article) <> 1 then
    raise exception 'Partial article edit survived a failure';
  end if;
  perform public.quietpress_save_post(article,
    '{"title":"Published","slug":"qp-test-saved","status":"published"}',null,owner_id,false);
  if not exists(select 1 from public.posts where id=article and published_at is not null)
     or not exists(select 1 from public.post_slug_redirects where post_id=article and slug=article::text)
     or (select count(*) from public.post_revisions where post_id=article) <> 2 then
    raise exception 'Publication, redirect and revision must persist together';
  end if;
end;
$$;
rollback;
