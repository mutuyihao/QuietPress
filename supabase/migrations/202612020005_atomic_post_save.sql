-- The dashboard and MCP commit the article, aliases, tag links and revision together.
create or replace function public.quietpress_save_post(
  post_id uuid, post_fields jsonb, tag_ids uuid[], editor_id uuid, is_new boolean
) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  previous public.posts;
  saved public.posts;
begin
  if not exists(select 1 from public.admin_profiles a where a.user_id = editor_id)
     or (current_user <> 'service_role' and editor_id is distinct from auth.uid()) then
    raise exception 'Administrator required' using errcode = '42501';
  end if;
  if is_new then
    saved := jsonb_populate_record(null::public.posts, post_fields);
    insert into public.posts (id, title, slug, excerpt, content_markdown, cover_image_url,
      status, seo_title, seo_description, canonical_url, noindex, reading_time_minutes, published_at, author_id)
    values (post_id, saved.title, saved.slug, saved.excerpt, saved.content_markdown, saved.cover_image_url,
      coalesce(saved.status, 'draft'), saved.seo_title, saved.seo_description, saved.canonical_url,
      coalesce(saved.noindex, false), coalesce(saved.reading_time_minutes, 1),
      case when saved.status = 'published' then statement_timestamp() else saved.published_at end, editor_id)
    returning * into saved;
  else
    select * into strict previous from public.posts p where p.id = post_id for update;
    saved := jsonb_populate_record(previous, post_fields);
    if previous.slug <> saved.slug then
      insert into public.post_slug_redirects (slug, post_id) values (previous.slug, previous.id)
      on conflict (slug) do nothing;
    end if;
    perform public.quietpress_update_post_status(array[previous.id], saved.status, post_fields);
  end if;

  if tag_ids is not null then
    delete from public.post_tags t where t.post_id = quietpress_save_post.post_id;
    insert into public.post_tags (post_id, tag_id)
      select quietpress_save_post.post_id, id from (select distinct unnest(tag_ids) as id) tags;
  end if;
  insert into public.post_revisions (post_id, title, content_markdown, excerpt, created_by)
    values (post_id, saved.title, saved.content_markdown, saved.excerpt, editor_id);
  return post_id;
end;
$$;
revoke all on function public.quietpress_save_post(uuid,jsonb,uuid[],uuid,boolean) from public, anon;
grant execute on function public.quietpress_save_post(uuid,jsonb,uuid[],uuid,boolean) to authenticated, service_role;
