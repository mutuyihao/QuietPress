-- Return the rows actually changed by the mutation. Existing installations
-- and editor saves can keep calling the original void-returning entry point.
create or replace function public.quietpress_update_post_status_rows(
  post_ids uuid[],
  next_status text,
  post_fields jsonb default '{}'::jsonb
)
returns table (id uuid, slug text)
language sql
security invoker
set search_path = ''
as $$
  update public.posts as p
  set status = next_status,
      published_at = case
        when next_status = 'published'
          and (p.status <> 'published' or p.published_at is null)
          then statement_timestamp()
        else p.published_at
      end,
      (title, slug, excerpt, content_markdown, cover_image_url, seo_title,
       seo_description, canonical_url, noindex, reading_time_minutes) = (
        select f.title, f.slug, f.excerpt, f.content_markdown, f.cover_image_url,
               f.seo_title, f.seo_description, f.canonical_url, f.noindex,
               f.reading_time_minutes
        from jsonb_populate_record(p, post_fields) as f
      )
  where p.id = any(post_ids)
    and (p.status is distinct from next_status
         or (next_status = 'published' and p.published_at is null)
         or post_fields <> '{}'::jsonb)
  returning p.id, p.slug;
$$;

revoke all on function public.quietpress_update_post_status_rows(uuid[], text, jsonb) from public, anon;
grant execute on function public.quietpress_update_post_status_rows(uuid[], text, jsonb) to authenticated, service_role;

create or replace function public.quietpress_update_post_status(
  post_ids uuid[], next_status text, post_fields jsonb default '{}'::jsonb
) returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform public.quietpress_update_post_status_rows(post_ids, next_status, post_fields);
end;
$$;
