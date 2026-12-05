-- Aggregate public read paths in the database. JSON results avoid the API's
-- row limit for complete taxonomy counts; every post path filters visibility.
create function public.quietpress_public_tag_counts()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(counts) order by counts.name,counts.id),'[]'::jsonb)
  from (
    select t.id,t.name,t.slug,t.created_at,count(p.id) as post_count
    from public.tags t
    left join public.post_tags pt on pt.tag_id=t.id
    left join public.posts p on p.id=pt.post_id
      and p.status='published' and p.published_at<=statement_timestamp()
    group by t.id,t.name,t.slug,t.created_at
  ) counts;
$$;

create function public.quietpress_related_posts(
  current_post_id uuid, tag_ids uuid[], limit_count integer default 3
)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  result jsonb;
begin
  if current_post_id is null or coalesce(cardinality(tag_ids),0)>1000 then
    raise exception 'Invalid public query identifiers' using errcode='22023';
  end if;
  with ranked as (
    select p.id,p.published_at,count(*) as shared_count
    from public.post_tags pt join public.posts p on p.id=pt.post_id
    where pt.tag_id=any(coalesce(tag_ids,'{}'::uuid[]))
      and p.id<>current_post_id and p.status='published' and p.published_at<=statement_timestamp()
    group by p.id,p.published_at
    order by shared_count desc,p.published_at desc,p.id desc
    limit least(greatest(coalesce(limit_count,3),1),100)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',p.id,'title',p.title,'slug',p.slug,'excerpt',p.excerpt,'status',p.status,
    'reading_time_minutes',p.reading_time_minutes,'views_count',p.views_count,
    'published_at',p.published_at,'created_at',p.created_at,'updated_at',p.updated_at,
    'content_version',p.content_version,
    'post_tags',coalesce((
      select jsonb_agg(jsonb_build_object('tags',jsonb_build_object('id',t.id,'name',t.name,'slug',t.slug)) order by t.id)
      from public.post_tags all_tags join public.tags t on t.id=all_tags.tag_id
      where all_tags.post_id=p.id
    ),'[]'::jsonb)
  ) order by r.shared_count desc,p.published_at desc,p.id desc),'[]'::jsonb)
    into result from ranked r join public.posts p on p.id=r.id;
  return result;
end;
$$;

create function public.quietpress_posts_by_tag(
  tag_slugs text[], page_number integer default 1, page_size integer default 10
)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  selected_page integer := greatest(coalesce(page_number,1),1);
  selected_size integer := least(greatest(coalesce(page_size,10),1),100);
  result jsonb;
begin
  if coalesce(cardinality(tag_slugs),0)>1000 then
    raise exception 'Invalid public query identifiers' using errcode='22023';
  end if;
  with target_tag as (
    select t.id from public.tags t where t.slug=any(coalesce(tag_slugs,'{}'::text[]))
    order by array_position(tag_slugs,t.slug) limit 1
  ), matched as (
    select p.id,p.published_at from public.post_tags pt join public.posts p on p.id=pt.post_id
    where pt.tag_id=(select id from target_tag)
      and p.status='published' and p.published_at<=statement_timestamp()
  ), paged as (
    select id,published_at from matched order by published_at desc,id desc
    limit selected_size offset (selected_page::bigint-1)*selected_size
  )
  select jsonb_build_object(
    'total',(select count(*) from matched),
    'items',coalesce((
      select jsonb_agg(jsonb_build_object(
        'id',p.id,'title',p.title,'slug',p.slug,'excerpt',p.excerpt,'status',p.status,
        'reading_time_minutes',p.reading_time_minutes,'views_count',p.views_count,
        'published_at',p.published_at,'created_at',p.created_at,'updated_at',p.updated_at,
        'content_version',p.content_version,
        'post_tags',coalesce((
          select jsonb_agg(jsonb_build_object('tags',jsonb_build_object('id',t.id,'name',t.name,'slug',t.slug)) order by t.id)
          from public.post_tags all_tags join public.tags t on t.id=all_tags.tag_id
          where all_tags.post_id=p.id
        ),'[]'::jsonb)
      ) order by p.published_at desc,p.id desc)
      from paged selected join public.posts p on p.id=selected.id
    ),'[]'::jsonb)
  ) into result;
  return result;
end;
$$;

revoke all on function public.quietpress_public_tag_counts() from public,anon,authenticated;
revoke all on function public.quietpress_related_posts(uuid,uuid[],integer) from public,anon,authenticated;
revoke all on function public.quietpress_posts_by_tag(text[],integer,integer) from public,anon,authenticated;
grant execute on function public.quietpress_public_tag_counts() to anon,authenticated,service_role;
grant execute on function public.quietpress_related_posts(uuid,uuid[],integer) to anon,authenticated,service_role;
grant execute on function public.quietpress_posts_by_tag(text[],integer,integer) to anon,authenticated,service_role;
