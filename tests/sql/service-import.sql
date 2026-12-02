begin;

do $$
declare
  service_fn text := 'public.import_quietpress_export_v1_as_admin(jsonb,jsonb,boolean,uuid)';
  session_fn text := 'public.import_quietpress_export_v1(jsonb,jsonb,boolean)';
  private_fn text := 'public.quietpress_import_content(jsonb,jsonb,boolean,uuid)';
  api_role text;
begin
  foreach api_role in array array['anon','authenticated','service_role'] loop
    if has_function_privilege(api_role, private_fn, 'EXECUTE')
       or has_function_privilege(api_role, service_fn, 'EXECUTE') <> (api_role = 'service_role')
       or has_function_privilege(api_role, session_fn, 'EXECUTE') <> (api_role = 'authenticated') then
      raise exception 'Import permission mismatch for %', api_role;
    end if;
  end loop;
end;
$$;

set local role service_role;
do $$
declare
  owner_id uuid := (select user_id from public.admin_profiles limit 1);
  target_slug text := 'rpc-import-' || gen_random_uuid()::text;
  fixture jsonb := jsonb_build_object(
    'meta', jsonb_build_object('app','quietpress','version',1),
    'posts', jsonb_build_array(jsonb_build_object('slug',target_slug,'title','Imported','content_markdown','Body'))
  );
  result jsonb;
begin
  if owner_id is null or auth.uid() is not null then raise exception 'Invalid service-role fixture'; end if;
  begin
    perform public.import_quietpress_export_v1_as_admin(fixture,'{}',false,gen_random_uuid());
    raise exception 'An inactive or unknown owner must be refused';
  exception when insufficient_privilege then null;
  end;
  -- A failing second post rolls back the first item as well.
  begin
    perform public.import_quietpress_export_v1_as_admin(
      jsonb_set(fixture,'{posts}',(fixture->'posts') || jsonb_build_array(jsonb_build_object('slug',target_slug || '-bad'))),
      '{}',false,owner_id);
    raise exception 'Invalid post accepted';
  exception when not_null_violation then null;
  end;
  if exists (select 1 from public.posts p where p.slug=target_slug) then raise exception 'Import was partially committed'; end if;
  result := public.import_quietpress_export_v1_as_admin(fixture,'{}',false,owner_id);
  if result->>'posts_created' <> '1'
     or not exists(select 1 from public.posts p where p.slug=target_slug and p.author_id=owner_id) then
    raise exception 'Service import must attribute the post to its explicit active owner';
  end if;
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub',owner_id)::text, true);
end;
$$;

set local role authenticated;
do $$
declare
  result jsonb;
begin
  result := public.import_quietpress_export_v1(
    '{"meta":{"app":"quietpress","version":1},"posts":[{"slug":"session-import-contract","title":"Session","content_markdown":"Body"}]}',
    '{"postConflicts":{"session-import-contract":"duplicate"}}', false);
  if coalesce((result->>'posts_created')::int,0) + coalesce((result->>'posts_duplicated')::int,0) <> 1 then
    raise exception 'An authenticated owner must retain the existing import RPC';
  end if;
end;
$$;
-- An authenticated non-owner cannot use the legacy entry or nominate a separate actor.
select set_config('request.jwt.claim.sub','372a6823-eeee-4111-a928-a905a3f07007',true);
select set_config('request.jwt.claims','{"sub":"372a6823-eeee-4111-a928-a905a3f07007"}',true);
do $$
begin
  begin
    perform public.import_quietpress_export_v1('{"meta":{"app":"quietpress","version":1}}','{}',false);
    raise exception 'Authenticated non-owner imported a package';
  exception when insufficient_privilege then null;
  end;
end;
$$;
rollback;
