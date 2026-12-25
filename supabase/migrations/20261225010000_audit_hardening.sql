-- Nalazi audita od 16. 7. 2026. koji su i dalje vrijedili.

begin;

-- 1) Agregatni viewovi (posjeti, konverzije) bili su čitljivi svim korisnicima.
--    Aplikacija ih ne čita iz preglednika.
revoke all on public.event_stats_daily, public.funnel_prijemni, public.conversion_rates
  from public, anon, authenticated;
grant select on public.event_stats_daily, public.funnel_prijemni, public.conversion_rates to service_role;

-- 2) Anonimni korisnik mogao je čitati i mijenjati sve gostujuće A/B dodjele.
--    Gosti dodjelu dobivaju kroz get_or_create_ab_assignment (SECURITY DEFINER).
drop policy if exists "ab_assign_own_rw" on public.ab_assignments;
create policy "ab_assign_own_rw" on public.ab_assignments for all
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 3) Povezani roditelj mogao je pročitati cijeli profil djeteta (i Stripe polja).
--    Portal koristi /api/parent/child-dashboard, koji vraća samo potrebna polja.
drop policy if exists "parent_read_child_profile" on public.profiles;

-- 4) SECURITY DEFINER funkcije bez fiksnog search_path.
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as signature
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.prosecdef
      and p.proowner = (select oid from pg_roles where rolname = current_user)
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
  loop
    execute format('alter function %s set search_path = public, pg_temp', f.signature);
  end loop;
end $$;

commit;
