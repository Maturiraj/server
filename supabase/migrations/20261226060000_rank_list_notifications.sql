-- "Javi mi kad izlaze rang-liste": prijava emailom bez računa, uz potvrdu adrese.
-- Klijent nema pristup tablicama. Poslužitelj radi kroz funkcije ispod, da se
-- granice i jednokratno slanje provode u jednoj naredbi.
begin;

create table public.rank_list_subscriptions (
  id                 uuid primary key default gen_random_uuid(),
  email              text not null unique check (email = lower(btrim(email)) and length(email) <= 254),
  consent_version    text not null,
  consent_at         timestamptz not null default now(),
  confirm_token_hash text not null unique,
  requested_at       timestamptz not null default now(),
  confirmed_at       timestamptz,
  sent_at            timestamptz
);
create index idx_rank_list_waiting on public.rank_list_subscriptions (confirmed_at)
  where confirmed_at is not null and sent_at is null;

-- Samo otisak adrese s tajnim ključem, najviše jedan dan.
create table public.rank_list_requests (
  ip_hash    text not null,
  created_at timestamptz not null default now()
);
create index idx_rank_list_requests on public.rank_list_requests (ip_hash, created_at);

alter table public.rank_list_subscriptions enable row level security;
alter table public.rank_list_requests enable row level security;
revoke all on public.rank_list_subscriptions, public.rank_list_requests from public, anon, authenticated;
grant select, delete on public.rank_list_subscriptions to service_role;

-- 'send'    pošalji potvrdu
-- 'skip'    adresa je već prijavljena ili je potvrda upravo poslana
-- 'limited' previše zahtjeva
create function public.request_rank_list_subscription(
  p_email text, p_consent_version text, p_token_hash text, p_ip_hash text
) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_email text := lower(btrim(p_email));
begin
  -- Redom, da istodobni zahtjevi ne prođu ispod granice.
  perform pg_advisory_xact_lock(hashtext('rank_list_subscriptions'));
  delete from public.rank_list_requests where created_at < now() - interval '1 day';
  delete from public.rank_list_subscriptions
   where (confirmed_at is null and requested_at < now() - interval '7 days')
      or sent_at < now() - interval '30 days';

  -- Škola dijeli jednu adresu, zato 20 na sat. Ukupna granica štiti domenu pošiljatelja.
  if (select count(*) from public.rank_list_requests r
       where r.ip_hash = p_ip_hash and r.created_at > now() - interval '1 hour') >= 20
     or (select count(*) from public.rank_list_requests) >= 1000 then
    return 'limited';
  end if;
  insert into public.rank_list_requests (ip_hash) values (p_ip_hash);

  insert into public.rank_list_subscriptions as s (email, consent_version, confirm_token_hash)
  values (v_email, p_consent_version, p_token_hash)
  on conflict (email) do update
    set consent_version = excluded.consent_version, consent_at = now(), requested_at = now(),
        confirm_token_hash = excluded.confirm_token_hash, confirmed_at = null, sent_at = null
    where (s.confirmed_at is null and s.requested_at < now() - interval '1 hour') or s.sent_at is not null;
  return case when found then 'send' else 'skip' end;
end $$;

-- Ponovljeni klik na istu poveznicu također vraća true.
create function public.confirm_rank_list_subscription(p_token_hash text) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update public.rank_list_subscriptions s set confirmed_at = coalesce(s.confirmed_at, now())
   where s.confirm_token_hash = p_token_hash and s.requested_at > now() - interval '7 days';
  return found;
end $$;

-- Redak se označi poslanim prije slanja, pa istodobni pozivi ne šalju isto.
create function public.claim_rank_list_batch(p_limit integer) returns table (id uuid, email text)
language sql security definer set search_path = pg_catalog as $$
  update public.rank_list_subscriptions s set sent_at = now()
   where s.id in (
     select w.id from public.rank_list_subscriptions w
      where w.confirmed_at is not null and w.sent_at is null
      order by w.confirmed_at limit least(p_limit, 100) for update skip locked)
  returning s.id, s.email
$$;

create function public.release_rank_list_batch(p_ids uuid[]) returns void
language sql security definer set search_path = pg_catalog as $$
  update public.rank_list_subscriptions s set sent_at = null where s.id = any (p_ids)
$$;

-- Prijava nije vezana uz račun, ali brisanje računa briše i nju.
create function public.delete_rank_list_subscription() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  delete from public.rank_list_subscriptions s where s.email = lower(btrim(old.email));
  return old;
end $$;
create trigger on_auth_user_deleted_rank_list
  before delete on auth.users
  for each row execute function public.delete_rank_list_subscription();

revoke all on function public.request_rank_list_subscription(text, text, text, text) from public, anon, authenticated;
revoke all on function public.confirm_rank_list_subscription(text) from public, anon, authenticated;
revoke all on function public.claim_rank_list_batch(integer) from public, anon, authenticated;
revoke all on function public.release_rank_list_batch(uuid[]) from public, anon, authenticated;
revoke all on function public.delete_rank_list_subscription() from public, anon, authenticated;
grant execute on function public.request_rank_list_subscription(text, text, text, text) to service_role;
grant execute on function public.confirm_rank_list_subscription(text) to service_role;
grant execute on function public.claim_rank_list_batch(integer) to service_role;
grant execute on function public.release_rank_list_batch(uuid[]) to service_role;

commit;
