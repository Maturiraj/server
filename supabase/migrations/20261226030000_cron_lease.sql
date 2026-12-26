-- Zakazani posao u jednom trenutku radi samo jedan niz poziva. Vercel isti
-- raspored povremeno pokrene dvaput, a svaki pregled košta poziv modela.
begin;

create table if not exists public.cron_leases (
  job        text primary key,
  holder     uuid not null,
  expires_at timestamptz not null
);
alter table public.cron_leases enable row level security;
revoke all on public.cron_leases from public, anon, authenticated;

-- Uzima ili produljuje zakup. Nastavak niza šalje isti p_holder. Zakup srušenog
-- poziva istječe sam; p_seconds = 0 ga otpušta.
create or replace function public.try_cron_lease(p_job text, p_holder uuid, p_seconds integer) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  insert into public.cron_leases as l (job, holder, expires_at)
  values (p_job, p_holder, now() + make_interval(secs => p_seconds))
  on conflict (job) do update set holder = excluded.holder, expires_at = excluded.expires_at
    where l.holder = excluded.holder or l.expires_at <= now();
  return found;
end $$;

-- PostgREST odgovor reže na 1000 redaka, pa se popis čita po stranicama.
create or replace function public.family_pro_user_ids_page(p_after uuid, p_limit integer) returns setof uuid
language sql stable security definer set search_path = pg_catalog as $$
  select f.id from public.family_pro_user_ids() as f(id)
  where p_after is null or f.id > p_after
  order by f.id limit least(p_limit, 1000)
$$;

revoke all on function public.try_cron_lease(text, uuid, integer) from public, anon, authenticated;
revoke all on function public.family_pro_user_ids_page(uuid, integer) from public, anon, authenticated;
grant execute on function public.try_cron_lease(text, uuid, integer) to service_role;
grant execute on function public.family_pro_user_ids_page(uuid, integer) to service_role;

commit;
