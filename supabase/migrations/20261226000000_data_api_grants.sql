-- Izričite dozvole za profiles i subscriptions.
--
-- config.toml ne uključuje auto_expose_new_tables, a RLS politika sama ne daje
-- pravo na tablicu. Bez ovoga na novoj bazi ne rade ni prijava ni naplata.
-- UPDATE nad profiles i dalje uređuje 20260715010000_profile_entitlement_guard.sql.
begin;

revoke select on table public.profiles from public, anon;
grant select on table public.profiles to authenticated, service_role;

revoke all on table public.subscriptions from public, anon, authenticated;
grant select on table public.subscriptions to authenticated;
grant select, insert, update, delete on table public.subscriptions to service_role;

commit;
