-- Granice zahtjeva po ključu i stroža provjera pretplata na obavijesti.
begin;

-- ─── Granica zahtjeva bez korisničkog računa ────────────────────────────────
-- ai_rate_limit traži postojećeg korisnika. Ovdje je ključ sažetak koji izračuna
-- poslužitelj; oblik jamči da se izvorna vrijednost ne može spremiti.
create table public.rate_limit_keys (
  key_hash        text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  route           text not null check (length(route) between 1 and 200),
  last_request_at timestamptz not null default now(),
  expires_at      timestamptz not null,
  primary key (key_hash, route)
);
create index idx_rate_limit_keys_expires on public.rate_limit_keys (expires_at);
alter table public.rate_limit_keys enable row level security;
revoke all on public.rate_limit_keys from public, anon, authenticated, service_role;

-- Isti ugovor kao ai_rate_limit_try: 0 = dopušteno, inače preostale milisekunde.
create function public.rate_limit_key_try(p_key_hash text, p_route text, p_window_ms integer) returns integer
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_window interval := make_interval(secs => p_window_ms / 1000.0);
  v_last   timestamptz;
begin
  if p_window_ms is null or p_window_ms <= 0 then return 0; end if;

  -- Svaki poziv počisti dio isteklih, pa zaseban raspored nije potreban.
  delete from public.rate_limit_keys k where (k.key_hash, k.route) in (
    select e.key_hash, e.route from public.rate_limit_keys e
     where e.expires_at < now() - interval '1 minute' limit 50 for update skip locked);

  insert into public.rate_limit_keys as k (key_hash, route, expires_at) values (p_key_hash, p_route, now() + v_window)
  on conflict (key_hash, route) do update set last_request_at = now(), expires_at = excluded.expires_at
    where k.last_request_at <= now() - v_window;
  if found then return 0; end if;

  select k.last_request_at into v_last from public.rate_limit_keys k where k.key_hash = p_key_hash and k.route = p_route;
  if v_last is null then return 0; end if;
  return greatest(1, ceil(extract(epoch from (v_last + v_window - now())) * 1000))::integer;
end $$;
revoke all on function public.rate_limit_key_try(text, text, integer) from public, anon, authenticated;
grant execute on function public.rate_limit_key_try(text, text, integer) to service_role;

-- ─── Pretplate na obavijesti ────────────────────────────────────────────────
-- Isto pravilo kao app/utils/pushSubscription.js i modul prijemni; mijenjaj ih zajedno.
create function public.push_endpoint_valid(p text) returns boolean
language sql immutable parallel safe set search_path = pg_catalog as $$
  select coalesce(length(p) <= 1024
    and p ~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)/[]!$%&''()*+,./0-9:;=@A-Z[^_a-z|~-]+(\?[]!$%&()*+,./0-9:;=?@A-Z[\\^_`a-z{|}~-]*)?$'
    and split_part(p, '?', 1) !~ '/\.{1,2}(/|$)', false)
$$;

-- Nekomprimirani P-256 ključ (prvi bajt 4) i tajna od 16 bajtova.
create function public.push_keys_valid(p_p256dh text, p_auth text) returns boolean
language sql immutable parallel safe set search_path = pg_catalog as $$
  select coalesce(p_p256dh ~ '^B[A-P][A-Za-z0-9_-]{85}={0,2}$' and p_auth ~ '^[A-Za-z0-9_-]{22}={0,2}$', false)
$$;

create function public.push_studiji_valid(p text[]) returns boolean
language sql immutable parallel safe set search_path = pg_catalog as $$
  select p is null or (cardinality(p) <= 200
    and not exists (select 1 from unnest(p) as s(id) where s.id is null or s.id !~ '^[A-Za-z0-9_-]{1,64}$'))
$$;

alter table public.push_subscriptions
  add column if not exists failed_count integer not null default 0,
  add column if not exists failed_since timestamptz,
  add column if not exists last_failed_on date;

-- Stari zapisi: NOT VALID ih ostavlja u tablici, ali bi svaka kasnija izmjena pala.
-- Zato se neispravni prvo ugase. Nakon objave:
--   1. pregledaj:  select id, created_at from push_subscriptions
--                  where not (push_endpoint_valid(endpoint) and push_keys_valid(p256dh, auth_key) and push_studiji_valid(studij_ids));
--   2. obriši te retke
--   3. alter table push_subscriptions validate constraint push_subscriptions_input_valid;
update public.push_subscriptions set active = false
 where active is distinct from false
   and not (public.push_endpoint_valid(endpoint) and public.push_keys_valid(p256dh, auth_key) and public.push_studiji_valid(studij_ids));

alter table public.push_subscriptions add constraint push_subscriptions_input_valid check (
  public.push_endpoint_valid(endpoint) and public.push_keys_valid(p256dh, auth_key) and public.push_studiji_valid(studij_ids)
) not valid;

-- 'sent'   uspjeh poništava brojač
-- 'gone'   push servis kaže da pretplate više nema
-- 'failed' broji se jednom dnevno, a gasi nakon pet neuspješnih dana bez uspjeha
--          kroz najmanje 14 dana, da je ne ugasi prolazni ispad servisa
create function public.record_push_result(p_id uuid, p_outcome text) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_active boolean;
  v_today  date := (now() at time zone 'UTC')::date;
begin
  if p_outcome is null or p_outcome not in ('sent', 'gone', 'failed') then raise exception 'PUSH_OUTCOME_INVALID'; end if;
  update public.push_subscriptions s set
    last_sent_at = case when p_outcome = 'sent' then now() else s.last_sent_at end,
    active = case
      when p_outcome = 'gone' then false
      when p_outcome = 'failed' and s.last_failed_on is distinct from v_today and s.failed_count + 1 >= 5 and s.failed_since <= now() - interval '14 days' then false
      else s.active end,
    failed_count = case when p_outcome = 'failed' then s.failed_count + (s.last_failed_on is distinct from v_today)::int else 0 end,
    failed_since = case when p_outcome = 'failed' then coalesce(s.failed_since, now()) end,
    last_failed_on = case when p_outcome = 'failed' then v_today end
  where s.id = p_id returning s.active into v_active;
  -- Ponovna prijava istog uređaja kreće od nule.
  if v_active = false then
    update public.push_subscriptions s set failed_count = 0, failed_since = null, last_failed_on = null where s.id = p_id;
  end if;
  return v_active;
end $$;
revoke all on function public.record_push_result(uuid, text) from public, anon, authenticated;
grant execute on function public.record_push_result(uuid, text) to service_role;

-- Pretplata gosta: provjera vlasništva i upis u jednoj naredbi, da dva istodobna
-- zahtjeva za istu novu adresu ne prođu oba. Vlasnik je onaj tko ima iste ključeve.
-- 'ok'; 'refused' = adresa pripada drugome; 'unknown_studij' = studij ne postoji
create function public.save_guest_push(
  p_session_id text, p_endpoint text, p_p256dh text, p_auth_key text,
  p_studij_ids text[], p_platform text, p_user_agent text
) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_studiji text[] := array(select distinct i from unnest(p_studij_ids) i order by i);
begin
  if nullif(p_session_id, '') is null then raise exception 'PUSH_SESSION_REQUIRED'; end if;
  if exists (select 1 from unnest(v_studiji) i where not exists (select 1 from public.studiji t where t.id = i)) then
    return 'unknown_studij';
  end if;

  insert into public.push_subscriptions as s (session_id, endpoint, p256dh, auth_key, studij_ids, platform, user_agent, active)
  values (p_session_id, p_endpoint, p_p256dh, p_auth_key, v_studiji, p_platform, left(p_user_agent, 512), true)
  on conflict (endpoint) do update
    -- Odjavljeni preglednik pripada gostu, a ne računu koji ga je ranije koristio.
    set user_id = null, session_id = excluded.session_id, studij_ids = excluded.studij_ids, platform = excluded.platform,
        user_agent = excluded.user_agent, active = true, failed_count = 0, failed_since = null, last_failed_on = null
    where s.p256dh = excluded.p256dh and s.auth_key = excluded.auth_key;
  return case when found then 'ok' else 'refused' end;
end $$;
revoke all on function public.save_guest_push(text, text, text, text, text[], text, text) from public, anon, authenticated;
grant execute on function public.save_guest_push(text, text, text, text, text[], text, text) to service_role;

-- Isto za prijavljenog korisnika: preuzima zapis istog uređaja i nakon gosta ili drugog
-- računa, što RLS izravnom upisu ne dopušta. Vlasnik je uvijek auth.uid(), a ne parametar.
create function public.save_my_push(
  p_endpoint text, p_p256dh text, p_auth_key text,
  p_studij_ids text[], p_platform text, p_user_agent text
) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_user    uuid := auth.uid();
  v_studiji text[] := array(select distinct i from unnest(p_studij_ids) i order by i);
begin
  if v_user is null then raise exception 'PUSH_LOGIN_REQUIRED'; end if;
  if exists (select 1 from unnest(v_studiji) i where not exists (select 1 from public.studiji t where t.id = i)) then
    return 'unknown_studij';
  end if;

  insert into public.push_subscriptions as s (user_id, endpoint, p256dh, auth_key, studij_ids, platform, user_agent, active)
  values (v_user, p_endpoint, p_p256dh, p_auth_key, v_studiji, left(p_platform, 32), left(p_user_agent, 512), true)
  on conflict (endpoint) do update
    set user_id = excluded.user_id, session_id = null, studij_ids = excluded.studij_ids, platform = excluded.platform,
        user_agent = excluded.user_agent, active = true, failed_count = 0, failed_since = null, last_failed_on = null
    where s.p256dh = excluded.p256dh and s.auth_key = excluded.auth_key;
  return case when found then 'ok' else 'refused' end;
end $$;
revoke all on function public.save_my_push(text, text, text, text[], text, text) from public, anon, authenticated, service_role;
grant execute on function public.save_my_push(text, text, text, text[], text, text) to authenticated;

commit;
