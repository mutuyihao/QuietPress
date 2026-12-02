-- The reset_at OUT parameter must not shadow the rate_limits column.
create or replace function public.check_rate_limit(
  rate_key text,
  window_seconds integer,
  max_requests integer
)
returns table (
  allowed boolean,
  remaining integer,
  reset_at timestamptz,
  retry_after integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
  current_count integer;
  current_reset_at timestamptz;
  next_reset_at timestamptz;
begin
  if rate_key is null or btrim(rate_key) = '' then
    raise exception 'rate_key is required' using errcode = '22023';
  end if;

  window_seconds := least(greatest(coalesce(window_seconds, 60), 1), 86400);
  max_requests := least(greatest(coalesce(max_requests, 5), 1), 100000);
  next_reset_at := now() + make_interval(secs => window_seconds);

  perform pg_advisory_xact_lock(hashtext(rate_key));

  delete from public.rate_limits as rl
  where rl.reset_at <= now() - interval '10 minutes';

  select rl.count, rl.reset_at
  into current_count, current_reset_at
  from public.rate_limits rl
  where rl.key = rate_key
  for update;

  if current_count is null or current_reset_at <= now() then
    insert into public.rate_limits (key, count, reset_at)
    values (rate_key, 1, next_reset_at)
    on conflict (key) do update
      set count = excluded.count,
          reset_at = excluded.reset_at
    returning rate_limits.count, rate_limits.reset_at
    into current_count, current_reset_at;
  else
    update public.rate_limits
    set count = count + 1
    where key = rate_key
    returning rate_limits.count, rate_limits.reset_at
    into current_count, current_reset_at;
  end if;

  allowed := current_count <= max_requests;
  remaining := greatest(max_requests - current_count, 0);
  reset_at := current_reset_at;
  retry_after := case
    when allowed then 0
    else greatest(1, ceil(extract(epoch from (current_reset_at - now())))::integer)
  end;

  return next;
end;
$$;
