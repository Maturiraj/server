-- Istekle rezervacije AI potrošnje. Kad se funkcija sruši usred odgovora, rezervacija
-- ostane 'reserved' i do kraja mjeseca umanjuje učenikov budžet.
begin;

-- 'expired' = ishod nije stigao. Za razliku od 'released', poruka se i dalje broji.
do $$
declare
  v_name text;
begin
  -- Naziv ograničenja na postojećoj bazi može biti drugačiji.
  for v_name in
    select c.conname from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and c.conkey = array[a.attnum]
    where c.conrelid = 'public.ai_usage_reservations'::regclass and c.contype = 'c' and a.attname = 'state'
  loop
    execute format('alter table public.ai_usage_reservations drop constraint %I', v_name);
  end loop;
end $$;
alter table public.ai_usage_reservations add constraint ai_usage_reservations_state_check
  check (state in ('reserved', 'uncertain', 'completed', 'released', 'expired'));
create index ai_usage_reservations_open_idx on public.ai_usage_reservations (expires_at) where state = 'reserved';

-- Vraća samo rezervirani iznos zapisa bez ishoda. Potvrđenu potrošnju (spent_microusd,
-- ai_usage_events) i 'uncertain' ne dira. Sat vremena nakon isteka dulje je od najduljeg
-- trajanja funkcije, pa kasni ishod više ne može stići.
create function public.ai_usage_expire() returns integer
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_count integer;
begin
  if not pg_try_advisory_xact_lock(hashtext('ai_usage_expire')) then return 0; end if;
  with open as (
    select r.request_id from public.ai_usage_reservations r
    where r.state = 'reserved' and r.expires_at < now() - interval '1 hour'
    -- Nužno: bez zaključavanja istodobni ishod i istek dvaput umanje isti iznos.
    for update skip locked
  ), expired as (
    update public.ai_usage_reservations r set state = 'expired' from open o where r.request_id = o.request_id
    returning r.user_id, r.period, r.reserved_microusd
  ), totals as (
    select e.user_id, e.period, sum(e.reserved_microusd)::bigint as amount, count(*) as n from expired e group by 1, 2
  ), returned as (
    update public.ai_usage_monthly m set reserved_microusd = greatest(0, m.reserved_microusd - t.amount)
    from totals t where m.user_id = t.user_id and m.period = t.period
  )
  select coalesce(sum(t.n), 0)::integer into v_count from totals t;
  return v_count;
end $$;
revoke all on function public.ai_usage_expire() from public, anon, authenticated;
grant execute on function public.ai_usage_expire() to service_role;

-- Isto kao dosad, uz 'expired' među završenim stanjima.
create or replace function public.ai_usage_prune()
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.ai_usage_events where created_at < now() - interval '90 days';
  delete from public.ai_usage_reservations where state in ('completed','released','expired') and created_at < now() - interval '90 days';
  delete from public.ai_usage_monthly where period < date_trunc('month', now() - interval '13 months')::date
    and not exists(select 1 from public.ai_usage_reservations r
      where r.user_id = ai_usage_monthly.user_id and r.period = ai_usage_monthly.period
        and r.state in ('reserved','uncertain'));
end $$;

commit;
