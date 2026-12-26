-- Besplatni studij uz račun i javni popis studija.
-- Samo dodaje: verzija aplikacije koja je već objavljena radi kao prije.
begin;

-- ─── Izbor besplatnog studija ───────────────────────────────────────────────
-- Ključ je onaj koji koristi kalkulator. Postoji li studij, provjerava ruta.
create table public.free_study_choice (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  studij_key text not null check (length(studij_key) between 1 and 160 and studij_key ~ '\S'),
  created_at timestamptz not null default now()
);
alter table public.free_study_choice enable row level security;
revoke all on table public.free_study_choice from public, anon, authenticated, service_role;
grant select on table public.free_study_choice to service_role;

-- Vraća spremljeni ključ: prvi izbor ostaje i kad je pozvana s drugim.
create function public.claim_free_study(p_user_id uuid, p_studij_key text) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_key text;
begin
  if p_user_id is null or p_studij_key is null or length(p_studij_key) not between 1 and 160 or p_studij_key !~ '\S' then
    raise exception 'FREE_STUDY_INVALID';
  end if;
  insert into public.free_study_choice (user_id, studij_key) values (p_user_id, p_studij_key)
  on conflict (user_id) do nothing;
  select c.studij_key into strict v_key from public.free_study_choice c where c.user_id = p_user_id;
  return v_key;
end $$;
revoke all on function public.claim_free_study(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.claim_free_study(uuid, text) to service_role;

-- ─── Javni popis studija ────────────────────────────────────────────────────
-- Bez praga, gradiva i opisa. security_invoker: pogled čita s pravima onoga tko
-- pita, pa vrijedi samo ono što je dano po stupcima ispod.
create view public.studiji_javno with (security_invoker = true) as
select
  s.id, s.fakultet_id, s.naziv, s.short, s.trajanje_god, s.upisnih_mjesta,
  s.tip_upisa, s.tip_upisa_label, s.popularnost, s.predmeti, s.napomena,
  s.prijava_od, s.prijava_do, s.prijava_do_iso, s.ispit, s.ispit_iso, s.cijena, s.kalk,
  f.short as fak_short, f.name as fak_name, f.grad, f.sym, f.color, f.glyph_bg, f.web_url
from public.studiji s
join public.fakulteti f on f.id = s.fakultet_id
where s.u_natjecaju;

revoke all on public.studiji_javno from public, anon, authenticated, service_role;
grant select on public.studiji_javno to anon, authenticated, service_role;
grant select on public.fakulteti to anon, authenticated, service_role;
grant select on public.studiji to service_role;
grant select (
  id, fakultet_id, naziv, short, trajanje_god, upisnih_mjesta, tip_upisa, tip_upisa_label, popularnost,
  predmeti, napomena, prijava_od, prijava_do, prijava_do_iso, ispit, ispit_iso, cijena, kalk, u_natjecaju
) on public.studiji to anon, authenticated;

commit;
