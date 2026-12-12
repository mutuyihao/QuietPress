begin;
do $$
declare
  owner_id uuid := (select user_id from public.admin_profiles limit 1);
  article uuid := gen_random_uuid();
  parent uuid := gen_random_uuid();
  archive jsonb;
  compact jsonb;
  restored jsonb;
begin
  if owner_id is null then raise exception 'Test fixture requires an installed admin'; end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  insert into public.posts(id,title,slug,content_markdown,author_id) values(article,'Portable backup',article::text,'Keep this body',owner_id);
  insert into public.comments(id,post_id,content) values(parent,article,'Parent');
  insert into public.comments(post_id,parent_id,content) values(article,parent,'Reply');
  insert into public.post_revisions(post_id,title,content_markdown,created_by) values(article,'Old','Old body',owner_id);
  insert into public.post_slug_redirects(post_id,slug) values(article,'backup-old-'||article::text);
  update public.posts set views_count = 123 where id = article;
  insert into public.view_events(post_id) values(article);
  archive := public.quietpress_export_backup();
  compact := public.quietpress_export_backup_without_view_events();
  if compact->'view_events_omitted' is distinct from 'true'::jsonb
     or compact->'view_events' is distinct from '[]'::jsonb
     or archive ? 'view_events_omitted'
     or not (archive->'view_events' @> jsonb_build_array(jsonb_build_object('post_id',article)))
     or not (compact->'posts' @> jsonb_build_array(jsonb_build_object('id',article,'views_count',123)))
     or (compact - 'view_events' - 'view_events_omitted') is distinct from (archive - 'view_events') then
    raise exception 'View-event omission changed other backup content or its summary';
  end if;
  begin
    perform public.quietpress_restore_backup(archive,owner_id);
    raise exception 'Nonempty restore unexpectedly succeeded' using errcode='P0002';
  exception when sqlstate 'P0001' then null;
  end;
  -- This transaction is always rolled back: CI runs it only on its isolated fixture.
  delete from public.posts;
  delete from public.tags;
  delete from public.newsletter_subscribers;
  update public.site_settings set base_url='https://backup-target.example';
  restored := public.quietpress_restore_backup(archive,owner_id);
  if not exists(select 1 from public.comments where post_id=article and parent_id=parent and content='Reply')
     or not exists(select 1 from public.post_revisions where post_id=article and content_markdown='Old body')
     or not exists(select 1 from public.post_slug_redirects where post_id=article and slug='backup-old-'||article::text)
     or (select base_url from public.site_settings where id='main') <> 'https://backup-target.example' then
    raise exception 'Portable backup round trip lost data or changed target configuration';
  end if;
  perform set_config('request.jwt.claim.sub','',true);
  begin
    perform public.quietpress_export_backup();
    raise exception 'Anonymous backup unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.quietpress_export_backup_without_view_events();
    raise exception 'Anonymous compact backup unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;
end;
$$;
rollback;
