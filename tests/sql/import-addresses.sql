begin;
update public.site_settings set base_url='https://destination.test' where id='main';
insert into public.posts(title,slug,content_markdown)
  values ('Original','qp-address','Original');
insert into public.post_slug_redirects(post_id,slug)
  select id, 'qp-old' from public.posts where slug='qp-address';

set local role service_role;
do $$
declare
  owner_id uuid := (select user_id from public.admin_profiles limit 1);
  payload jsonb := '{
    "meta":{"app":"quietpress","version":1},
    "settings":{"site_name":"Source name","base_url":"https://source.test"},
    "posts":[
      {"slug":"qp-address","title":"Copy","content_markdown":"a"},
      {"slug":"qp-address-imported","title":"Reserved","content_markdown":"b"},
      {"slug":"qp-old","title":"Would hide redirect","content_markdown":"c"}
    ]
  }';
  result jsonb;
begin
  result := public.import_quietpress_export_v1_as_admin(payload,
    '{"postConflicts":{"qp-address":"duplicate","qp-old":"overwrite"}}',true,owner_id);
  if result->>'posts_duplicated' <> '1' or result->>'posts_skipped' <> '1'
    or not exists(select 1 from public.posts where slug='qp-address-imported' and title='Reserved')
    or not exists(select 1 from public.posts where slug='qp-address-imported-2' and title='Copy')
    or exists(select 1 from public.posts where slug='qp-old')
    or not exists(select 1 from public.site_settings where site_name='Source name' and base_url='https://destination.test') then
    raise exception 'Unexpected import address changes %',result;
  end if;
  result := public.import_quietpress_export_v1_as_admin(payload,
    '{"postConflicts":{"qp-old":"duplicate"}}',false,owner_id);
  if not exists(select 1 from public.posts where slug='qp-old-imported') then
    raise exception 'Missing duplicate of historical address';
  end if;
end;
$$;
rollback;
