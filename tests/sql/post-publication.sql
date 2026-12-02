-- Run against the local test database after applying the app migrations.
begin;

insert into public.posts (id, title, slug, content_markdown, status, published_at)
values
  ('da7ada7a-0000-4000-8000-000000000001', 'Archive', 'qp-test-archive', 'content', 'archived', '2020-01-01Z'),
  ('da7ada7a-0000-4000-8000-000000000002', 'Published', 'qp-test-published', 'content', 'published', '2020-01-01Z'),
  ('da7ada7a-0000-4000-8000-000000000003', 'Draft', 'qp-test-draft', 'content', 'draft', null),
  ('da7ada7a-0000-4000-8000-000000000004', 'Scheduled', 'qp-test-scheduled', 'content', 'scheduled', '2100-01-01Z');

do $$
declare
  changed_slugs text[];
  ids uuid[] := array[
    'da7ada7a-0000-4000-8000-000000000001'::uuid,
    'da7ada7a-0000-4000-8000-000000000002'::uuid,
    'da7ada7a-0000-4000-8000-000000000003'::uuid,
    'da7ada7a-0000-4000-8000-000000000004'::uuid
  ];
begin
  select array_agg(r.slug order by r.slug) into changed_slugs
  from public.quietpress_update_post_status_rows(ids, 'published') as r;
  if changed_slugs is distinct from array['qp-test-archive','qp-test-draft','qp-test-scheduled']::text[] then
    raise exception 'Only actually republished posts should be returned';
  end if;
  if exists (select from public.quietpress_update_post_status_rows(ids, 'published')) then
    raise exception 'An already applied batch should change no rows';
  end if;
  if (select count(*) from public.posts where id = any(ids) and status = 'published'
      and published_at = statement_timestamp()) <> 3 then
    raise exception 'Draft, archived and scheduled posts must publish now';
  end if;
  perform public.quietpress_update_post_status(array[ids[2]], 'published', '{"excerpt":"Edited"}');
  if not exists (select 1 from public.posts where id = ids[2]
      and published_at = '2020-01-01Z' and excerpt = 'Edited' and title = 'Published') then
    raise exception 'An editor save must preserve publication time and omitted fields';
  end if;
  perform public.quietpress_update_post_status(array[ids[2]], 'published', '{"excerpt":null}');
  if exists (select 1 from public.posts where id = ids[2] and excerpt is not null) then
    raise exception 'Explicit null must clear an optional field';
  end if;
  perform public.quietpress_update_post_status(array[ids[2]], 'archived');
  if not exists (select 1 from public.posts where id = ids[2]
      and status = 'archived' and published_at = '2020-01-01Z') then
    raise exception 'Archiving must preserve publication time';
  end if;
end;
$$;

set local role authenticated;
select public.quietpress_update_post_status(array['da7ada7a-0000-4000-8000-000000000002'::uuid], 'published');
reset role;

do $$
begin
  if (select status from public.posts where id = 'da7ada7a-0000-4000-8000-000000000002') <> 'archived' then
    raise exception 'The status update must enforce the existing admin RLS policy';
  end if;
  if has_function_privilege('anon', 'public.quietpress_update_post_status(uuid[],text,jsonb)', 'EXECUTE')
     or has_function_privilege('anon', 'public.quietpress_update_post_status_rows(uuid[],text,jsonb)', 'EXECUTE') then
    raise exception 'Anonymous access must not be granted';
  end if;
end;
$$;
rollback;
