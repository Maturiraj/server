-- Čitanje studija i pragova: klijent čita studiji_javno, a ostalo daje poslužitelj.
--
-- REDOSLIJED: primijeni tek kad su objavljene nove rute modula prijemni i kad ovi
-- čitači više ne čitaju pragovi, studiji_view ni studiji.opis/gradivo iz preglednika:
--   app/prijemni/page.js i components/prijemni/TrendChart.jsx (lib/prijemni/api.js)
--   components/prijemni/PrijemniListView.jsx (pragovi.last_verified_at)
--   app/medicinar/[studijId]/page.js
--   app/admin/prijemni/page.js
--   app/api/og/compare/route.js (popravak je u grani fix/istek-plana)
-- Prije toga bi te stranice ostale bez podataka. Otvorene kartice treba osvježiti.
begin;

drop policy if exists "pragovi_public_read" on public.pragovi;

-- Oduzima i ranija prava po stupcima.
revoke all on table public.pragovi, public.studiji from public, anon, authenticated;
revoke all on table public.studiji_view from public, anon, authenticated;
-- Pogled je dosad čitao s pravima vlasnika, mimo prava na tablice.
alter view public.studiji_view set (security_invoker = true);

grant select (
  id, fakultet_id, naziv, short, trajanje_god, upisnih_mjesta, tip_upisa, tip_upisa_label, popularnost,
  predmeti, napomena, prijava_od, prijava_do, prijava_do_iso, ispit, ispit_iso, cijena, kalk, u_natjecaju
) on public.studiji to anon, authenticated;

grant select, insert, update, delete on table public.pragovi, public.studiji to service_role;
grant usage on sequence public.pragovi_id_seq to service_role;
grant select on table public.studiji_view, public.fakulteti to service_role;

commit;
