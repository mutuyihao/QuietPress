-- Keep list responses independent of article body size. Previous migrations
-- remain immutable; the full post model is still available to detail reads.
create or replace function public.quietpress_admin_posts(
  search_query text default '',
  filter_status text default 'all',
  page_number integer default 1,
  page_size integer default 50
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  query_text text := left(regexp_replace(btrim(coalesce(search_query, '')), '\s+', ' ', 'g'), 200);
  query_pattern text;
  selected_status text := coalesce(filter_status, 'all');
  selected_page integer := greatest(coalesce(page_number, 1), 1);
  selected_size integer := least(greatest(coalesce(page_size, 50), 1), 100);
  result jsonb;
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'Unauthorized' using errcode = '42501';
  end if;
  if selected_status not in ('all', 'draft', 'scheduled', 'published', 'archived') then
    raise exception 'Invalid post status' using errcode = '22023';
  end if;
  query_pattern := '%' || replace(replace(replace(query_text, '\', '\\'), '%', '\%'), '_', '\_') || '%';

  with matched as (
    select p.id,p.title,p.slug,p.excerpt,p.status,p.reading_time_minutes,
      p.views_count,p.published_at,p.created_at,p.updated_at,p.content_version
    from public.posts p
    where query_text = ''
      or p.title ilike query_pattern escape '\'
      or coalesce(p.excerpt, '') ilike query_pattern escape '\'
      or exists (
        select 1 from public.post_tags pt join public.tags t on t.id = pt.tag_id
        where pt.post_id = p.id and t.name ilike query_pattern escape '\'
      )
  ), counts as (
    select count(*) as all_count,
      count(*) filter (where status = 'draft') as draft,
      count(*) filter (where status = 'scheduled') as scheduled,
      count(*) filter (where status = 'published') as published,
      count(*) filter (where status = 'archived') as archived
    from matched
  ), paged as (
    select * from matched
    where selected_status = 'all' or status = selected_status
    order by updated_at desc, id desc
    limit selected_size offset (selected_page::bigint - 1) * selected_size
  )
  select jsonb_build_object(
    'total', case selected_status when 'draft' then c.draft when 'scheduled' then c.scheduled
      when 'published' then c.published when 'archived' then c.archived else c.all_count end,
    'statusCounts', jsonb_build_object('all', c.all_count, 'draft', c.draft,
      'scheduled', c.scheduled, 'published', c.published, 'archived', c.archived),
    'items', coalesce((
      select jsonb_agg(to_jsonb(p) || jsonb_build_object('post_tags', coalesce((
        select jsonb_agg(jsonb_build_object('tags', jsonb_build_object(
          'id',t.id,'name',t.name,'slug',t.slug
        )) order by t.id)
        from public.post_tags pt join public.tags t on t.id = pt.tag_id where pt.post_id = p.id
      ), '[]'::jsonb)) order by p.updated_at desc, p.id desc)
      from paged p
    ), '[]'::jsonb)
  ) into result from counts c;
  return result;
end;
$$;

revoke all on function public.quietpress_admin_posts(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.quietpress_admin_posts(text, text, integer, integer) to authenticated;
