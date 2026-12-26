-- Redak profila stvara okidač pri registraciji (handle_new_user), a briše se s
-- računom (on delete cascade). Aplikacija to ne radi izravno, pa korisniku ostaju
-- čitanje i izmjena polja koja dopušta 20260715010000_profile_entitlement_guard.sql.
begin;

-- Oduzima i ista prava po stupcima.
revoke insert, delete, truncate, references, trigger on table public.profiles from public, anon, authenticated;

commit;
