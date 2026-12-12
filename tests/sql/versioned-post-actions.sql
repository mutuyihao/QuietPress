begin;
select set_config('request.jwt.claim.sub', (select user_id::text from public.admin_profiles limit 1), true);
set local role authenticated;

do $$
declare
  stale uuid := gen_random_uuid();
  keep uuid := gen_random_uuid();
  missing uuid := gen_random_uuid();
  selected jsonb;
  outcomes jsonb;
begin
  if not public.is_admin(auth.uid()) then raise exception 'Requires an installed admin'; end if;
  if has_function_privilege('anon','public.quietpress_mutate_selected_posts(jsonb,text)','EXECUTE') then
    raise exception 'Public mutation access';
  end if;
  insert into public.posts(id,title,slug,status,content_markdown) values
    (stale,'Old',stale::text,'draft','Old body'),
    (keep,'Keep',keep::text,'draft','Body');
  select jsonb_object_agg(p.id, p.content_version) into selected from public.posts p where p.id in (stale,keep);
  selected := selected || jsonb_build_object(missing::text,gen_random_uuid());
  update public.posts set content_markdown='New body' where id=stale;
  update public.posts set views_count=views_count+1 where id=keep;
  select jsonb_object_agg(r.id,r.outcome) into outcomes
    from public.quietpress_mutate_selected_posts(selected,'published') r;
  if outcomes is distinct from jsonb_build_object(stale::text,'conflict',keep::text,'changed',missing::text,'missing')
     or not exists(select 1 from public.posts where id=stale and status='draft' and content_markdown='New body')
     or not exists(select 1 from public.posts where id=keep and status='published' and published_at is not null)
  then raise exception 'Incorrect versioned publish result %',outcomes; end if;
  select jsonb_object_agg(r.id,r.outcome) into outcomes
    from public.quietpress_mutate_selected_posts(selected,'delete') r;
  if outcomes is distinct from jsonb_build_object(stale::text,'conflict',keep::text,'conflict',missing::text,'missing')
    then raise exception 'Old version deleted updated rows'; end if;
  select jsonb_object_agg(p.id, p.content_version) into selected from public.posts p where p.id=keep;
  if (select outcome from public.quietpress_mutate_selected_posts(selected,'published')) is distinct from 'unchanged'
    then raise exception 'Publishing the same version should be a no-op'; end if;
  if (select outcome from public.quietpress_mutate_selected_posts(selected,'delete')) is distinct from 'changed'
    then raise exception 'Selected version was not deleted'; end if;
  if exists(select 1 from public.posts where id=keep) then raise exception 'Deleted row remains'; end if;
end;
$$;
rollback;
