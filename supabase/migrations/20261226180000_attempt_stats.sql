-- Statistika simulatora: učenik dobiva svoj percentil i zbirne podatke skupine. Računa se
-- kao u lib/discere/percentile.js: najbolji rezultat po učeniku, a ispod deset različitih
-- učenika nema prikaza. Pokušaj zapisuje poslužitelj; učenik ga samo čita.
begin;

-- Oduzima i ista prava po stupcima. Aplikacija iz preglednika u ovu tablicu ne piše.
revoke insert, update, delete, truncate, references, trigger on public.simulator_attempts from public, anon, authenticated;
grant select, insert, update on public.simulator_attempts to service_role;

create or replace function public.compute_attempt_percentile(p_attempt_id uuid)
returns numeric language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_target     text;
  v_score      numeric;
  v_percentile numeric;
begin
  -- Učenik smije pitati za svoj pokušaj, a poslužitelj za svaki.
  select a.target_studij_id, a.score_pct into v_target, v_score
  from public.simulator_attempts a
  where a.id = p_attempt_id and a.status = 'completed'
    and (a.user_id = auth.uid() or auth.role() = 'service_role');
  if v_target is null or v_score is null then return null; end if;

  select case when count(*) >= 10 then round(100.0 * count(*) filter (where b.best < v_score) / count(*)) end
    into v_percentile
  from (
    select max(a.score_pct) as best from public.simulator_attempts a
    where a.target_studij_id = v_target and a.status = 'completed' and a.score_pct is not null
    group by a.user_id
  ) b;

  update public.simulator_attempts a set percentile = v_percentile where a.id = p_attempt_id;
  return v_percentile;
end $$;
revoke all on function public.compute_attempt_percentile(uuid) from public, anon;
grant execute on function public.compute_attempt_percentile(uuid) to authenticated, service_role;

-- Pogled namjerno čita s pravima vlasnika, jer zbraja tuđe pokušaje; zato vraća samo
-- dovoljno velike skupine i cijele brojeve. max_score je rezultat jedne osobe, pa ostaje
-- prazan stupac. Tipovi stupaca ostaju isti.
create or replace view public.simulator_stats as
select
  b.target_studij_id,
  sum(b.attempts)::bigint as total_attempts,
  count(*) as unique_users,
  round(avg(b.best)) as avg_score,
  round(percentile_cont(0.5) within group (order by b.best))::double precision as median_score,
  round(percentile_cont(0.9) within group (order by b.best))::double precision as p90_score,
  round(percentile_cont(0.75) within group (order by b.best))::double precision as p75_score,
  round(percentile_cont(0.25) within group (order by b.best))::double precision as p25_score,
  null::numeric as max_score
from (
  select a.target_studij_id, a.user_id, count(*) as attempts, max(a.score_pct) as best
  from public.simulator_attempts a
  where a.status = 'completed' and a.score_pct is not null
  group by a.target_studij_id, a.user_id
) b
group by b.target_studij_id
having count(*) >= 10;
revoke all on public.simulator_stats from public, anon, authenticated;
grant select on public.simulator_stats to authenticated, service_role;

-- Ranije izračunati percentili iz premalih skupina.
update public.simulator_attempts a set percentile = null
where a.percentile is not null
  and not exists (select 1 from public.simulator_stats s where s.target_studij_id = a.target_studij_id);

commit;
