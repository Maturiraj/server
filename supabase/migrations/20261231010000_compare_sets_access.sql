-- Prava za spremljene usporedbe: korisnik čita i briše svoje, a sprema ih poslužitelj.
--
-- REDOSLIJED: primijeni tek kad je objavljena ruta POST /api/prijemni/compare-sets
-- (prijemni#10). Dotadašnji klijent sprema izravno, pa bi mu spremanje prestalo raditi.
begin;

alter table public.user_compare_sets enable row level security;

drop policy if exists "Users manage own compare sets" on public.user_compare_sets;
drop policy if exists compare_sets_select_own on public.user_compare_sets;
drop policy if exists compare_sets_delete_own on public.user_compare_sets;

create policy compare_sets_select_own on public.user_compare_sets
  for select to authenticated using ((select auth.uid()) = user_id);
create policy compare_sets_delete_own on public.user_compare_sets
  for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on table public.user_compare_sets from public, anon, authenticated;
grant select, delete on table public.user_compare_sets to authenticated;
grant select, insert, update, delete on table public.user_compare_sets to service_role;

commit;
