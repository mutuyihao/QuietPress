-- RLS controls which rows can be read. Column grants also constrain the
-- representation available for approved comments in the Data API.
revoke select on public.comments from public, anon, authenticated;
grant select (id, post_id, parent_id, author_name, content, status, created_at)
  on public.comments to anon, authenticated;

-- Subscription changes only go through the rate-limited server route.
revoke insert, update on public.newsletter_subscribers from public, anon;
drop policy if exists "Allow public insert" on public.newsletter_subscribers;
