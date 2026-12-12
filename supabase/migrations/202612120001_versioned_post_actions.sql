-- Apply an author's selection only to the article versions they actually saw.
-- The JSON object maps post IDs to content versions and fits one page of posts.
create function public.quietpress_mutate_selected_posts(targets jsonb, operation text)
returns table (id uuid, slug text, outcome text)
language plpgsql security invoker set search_path = '' as $$
declare
  target record;
  current_version text;
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'Unauthorized' using errcode = '42501';
  end if;
  if operation is null or operation not in ('published','archived','delete')
      or jsonb_typeof(targets) is distinct from 'object'
      or (select count(*) from jsonb_object_keys(targets)) > 100 then
    raise exception 'Invalid post operation' using errcode = '22023';
  end if;

  for target in select key::uuid as post_id, value as version
      from jsonb_each_text(targets) order by 1 loop
    id := target.post_id;
    slug := null;
    select p.content_version into current_version
      from public.posts p where p.id = target.post_id for update;
    if not found then
      outcome := 'missing';
    elsif target.version is distinct from current_version then
      outcome := 'conflict';
    elsif operation = 'delete' then
      delete from public.posts p
        where p.id = target.post_id and p.content_version = target.version
        returning p.slug into slug;
      if not found then raise exception 'Post deletion failed'; end if;
      outcome := 'changed';
    else
      update public.posts p set status = operation,
        published_at = case when operation = 'published' then statement_timestamp()
          else p.published_at end
        where p.id = target.post_id and p.content_version = target.version
          and (p.status <> operation or (operation = 'published' and p.published_at is null))
        returning p.slug into slug;
      outcome := case when found then 'changed' else 'unchanged' end;
    end if;
    return next;
  end loop;
end;
$$;
revoke all on function public.quietpress_mutate_selected_posts(jsonb,text) from public, anon, authenticated;
grant execute on function public.quietpress_mutate_selected_posts(jsonb,text) to authenticated;
