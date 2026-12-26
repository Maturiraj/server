-- Statistika simulatora: učenik dobiva svoj percentil i zbirne podatke skupine.
-- Ispod deset različitih učenika nema prikaza, kao ni u lib/discere/percentile.js.
begin;

create or replace function public.compute_attempt_percentile(p_attempt_id uuid)
returns numeric language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_target     text;
  v_score      numeric;
  v_percentile numeric;
begin
  -- Poslužitelj smije računati za svakoga; okidač radi u ime vlasnika pokušaja.
  select a.target_studij_id, a.score_pct into v_target, v_score
  from public.simulator_attempts a
  where a.id = p_attempt_id and a.status = 'completed'
    and (a.user_id = auth.uid() or auth.role() = 'service_role');
  if v_target is null or v_score is null then return null; end if;

  select case when count(distinct a.user_id) >= 10
           then round(100.0 * count(*) filter (where a.score_pct < v_score) / count(*), 1) end
    into v_percentile
  from public.simulator_attempts a
  where a.target_studij_id = v_target and a.status = 'completed' and a.score_pct is not null;

  update public.simulator_attempts a set percentile = v_percentile where a.id = p_attempt_id;
  return v_percentile;
end $$;
revoke all on function public.compute_attempt_percentile(uuid) from public, anon;
grant execute on function public.compute_attempt_percentile(uuid) to authenticated, service_role;

-- Pogled namjerno čita s pravima vlasnika, jer zbraja tuđe pokušaje; zato vraća samo
-- dovoljno velike skupine. max_score je rezultat jedne osobe, pa ostaje prazan stupac.
create or replace view public.simulator_stats as
select
  target_studij_id,
  count(*) filter (where status = 'completed') as total_attempts,
  count(distinct user_id) filter (where status = 'completed') as unique_users,
  avg(score_pct) filter (where status = 'completed') as avg_score,
  percentile_cont(0.5) within group (order by score_pct) filter (where status = 'completed') as median_score,
  percentile_cont(0.9) within group (order by score_pct) filter (where status = 'completed') as p90_score,
  percentile_cont(0.75) within group (order by score_pct) filter (where status = 'completed') as p75_score,
  percentile_cont(0.25) within group (order by score_pct) filter (where status = 'completed') as p25_score,
  null::numeric as max_score
from public.simulator_attempts
group by target_studij_id
having count(distinct user_id) filter (where status = 'completed' and score_pct is not null) >= 10;
revoke all on public.simulator_stats from public, anon, authenticated;
grant select on public.simulator_stats to authenticated, service_role;

-- Ranije izračunati percentili iz premalih skupina.
update public.simulator_attempts a set percentile = null
where a.percentile is not null
  and not exists (select 1 from public.simulator_stats s where s.target_studij_id = a.target_studij_id);

commit;
