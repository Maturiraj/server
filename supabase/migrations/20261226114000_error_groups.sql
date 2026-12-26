-- Kvarovi preglednika i poslužitelja, grupirani. Redak je vrsta kvara, a ne događaj:
-- nema računa, adrese, parametara ni izvorne poruke. Oblik priprema lib/analytics/errorReport.js.
begin;

create table maturiraj_admin.error_group (
  fingerprint text primary key,
  origin      text not null check (origin in ('preglednik', 'posluzitelj')),
  route       text not null check (route ~ '^/[][a-zA-Z0-9./-]{0,159}$'),
  name        text not null check (name in (
    'Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'URIError', 'AggregateError',
    'AbortError', 'TimeoutError', 'NetworkError', 'NotAllowedError', 'NotFoundError', 'NotSupportedError',
    'InvalidStateError', 'SecurityError', 'QuotaExceededError', 'ChunkLoadError', 'PostgrestError',
    'AuthApiError', 'AuthError', 'AuthSessionMissingError')),
  message     text not null check (message in ('',
    'Cannot read properties of undefined', 'Cannot read properties of null', 'is not a function',
    'is not a constructor', 'is not iterable', 'is not defined', 'Hydration failed', 'Loading chunk failed',
    'Failed to fetch', 'is not valid JSON', 'Maximum call stack', 'exceeded the quota', 'Invalid time value',
    'timed out')
    or message ~ '^Minified React error #[0-9]{1,3}$|^kod (PGRST[0-9]{3}|[0-9][0-9A-Z]{4}|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EPIPE|ENOENT)$'),
  location    text not null check (location ~ '^([][A-Za-z0-9_.~-]{1,75}[.](js|mjs|jsx|ts|tsx):[0-9]{1,7}:[0-9]{1,7})?$'
    and location !~ '[0-9]+[.][0-9]+[.][0-9]+[.][0-9]+'),
  count       integer not null check (count > 0),
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now()
);
create index on maturiraj_admin.error_group (last_seen);
create index on maturiraj_admin.error_group (origin, first_seen);
alter table maturiraj_admin.error_group enable row level security;
revoke all on maturiraj_admin.error_group from public, anon, authenticated, service_role;

create function public.record_error_group(
  p_origin text, p_route text, p_name text, p_message text, p_location text, p_count integer
) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_count integer := least(greatest(coalesce(p_count, 1), 1), 1000);
  v_key   text := md5(concat_ws('|', p_origin, p_route, p_name, p_message, p_location));
begin
  update maturiraj_admin.error_group g
     set count = least(g.count::bigint + v_count, 2147483647)::integer, last_seen = now()
   where g.fingerprint = v_key;
  if found then return true; end if;

  perform pg_advisory_xact_lock(hashtext('error_group'));
  if (select count(*) from maturiraj_admin.error_group g
       where g.origin = p_origin and g.first_seen > now() - interval '1 day') >= 1000 then
    return false;
  end if;
  insert into maturiraj_admin.error_group as g (fingerprint, origin, route, name, message, location, count)
  values (v_key, p_origin, p_route, p_name, p_message, p_location, v_count)
  on conflict (fingerprint) do update set count = g.count + excluded.count, last_seen = now();
  return true;
end $$;
revoke all on function public.record_error_group(text, text, text, text, text, integer) from public, anon, authenticated;
grant execute on function public.record_error_group(text, text, text, text, text, integer) to service_role;

-- Rokovi čuvanja; poziva je dnevni posao archive-expired-targets.
create function public.purge_expired_reports() returns void
language sql security definer set search_path = pg_catalog as $$
  delete from public.game_question_reports r
   where r.created_at < now() - interval '1 year'
      or (r.status in ('resolved', 'dismissed') and r.created_at < now() - interval '180 days');
  delete from maturiraj_admin.error_group g where g.last_seen < now() - interval '30 days';
  delete from maturiraj_admin.operational_event e where e.occurred_at < now() - interval '91 days';
$$;
revoke all on function public.purge_expired_reports() from public, anon, authenticated;
grant execute on function public.purge_expired_reports() to service_role;

create function maturiraj_admin.read_error_groups(period_days integer, page_number integer)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  days integer := case when period_days in (1, 7, 30) then period_days else 7 end;
  page_index integer := least(greatest(coalesce(page_number, 0), 0), 10000);
begin
  perform maturiraj_admin.require_admin();
  return (select jsonb_build_object('rows', coalesce(jsonb_agg(to_jsonb(rows)), '[]'::jsonb)) from (
    select fingerprint, origin, route, name, message, location, count, first_seen, last_seen
    from maturiraj_admin.error_group
    where last_seen >= now() - make_interval(days => days) and last_seen >= now() - interval '30 days'
    order by last_seen desc, fingerprint offset (page_index * 25) limit 26
  ) rows);
end $$;
create function public.admin_error_groups(period_days integer, page_number integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select maturiraj_admin.read_error_groups(period_days, page_number)
$$;
revoke all on function maturiraj_admin.read_error_groups(integer, integer),
  public.admin_error_groups(integer, integer) from public, anon, authenticated, service_role;
grant execute on function maturiraj_admin.read_error_groups(integer, integer),
  public.admin_error_groups(integer, integer) to authenticated;

commit;
