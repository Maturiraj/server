-- Tjedni pregledi čitaju profile zajedno s ciljnim studijima. Tablice nemaju
-- međusobni strani ključ (obje vode na auth.users), pa PostgREST-u vezu daje ova
-- funkcija. Podaci i prava na tablice se ne mijenjaju.
begin;

create or replace function public.user_target_studiji(public.profiles) returns setof public.user_target_studiji
language sql stable set search_path = pg_catalog as $$
  select t.* from public.user_target_studiji t where t.user_id = $1.id
$$;
revoke all on function public.user_target_studiji(public.profiles) from public, anon, authenticated;
grant execute on function public.user_target_studiji(public.profiles) to service_role;

notify pgrst, 'reload schema';
commit;
