-- Pragovi i uvjeti prijemnih prema službenim izvorima, provjereno 26. 12. 2026.
--
-- azvo: AZVO, Bodovni pragovi (22. 9. 2025.), stupac "Potrebno bodova"
-- unizg: Sveučilište u Zagrebu, natječaj za upis 2026./2027.
-- fdmri: Fakultet dentalne medicine Rijeka, uvjeti upisa 2026./2027.
-- uniri: Sveučilište u Rijeci, natječaj za upis 2026./2027.
--
-- Vrijednost bez izvora ostaje prazna.
begin;

-- ─── Pragovi ────────────────────────────────────────────────────────────────
insert into public.pragovi (studij_id, godina, prag, source, source_url, verified)
select v.id, 2025, v.prag, 'AZVO', 'https://www.srednja.hr/app/uploads/2025/09/bodovni-prag-za-upis-fakulteta-2025.pdf', true
from (values
  ('mef_zg__medicina',  654.3),
  ('sfzg__dentalna',    714),
  ('vef__vet',          503.6),
  ('kif__kineziologija',468.2),
  ('afz__arhitektura',  642.7),
  ('adu__gluma',        703.6),
  ('adu__reziija',      533.2),
  ('adu__dramaturgija', 716.9),
  ('medri__medicina',   621.9),
  ('medri__dentalna',   651.5)
) as v(id, prag)
join public.studiji s on s.id = v.id
on conflict (studij_id, godina) do update set
  prag = excluded.prag, source = excluded.source, source_url = excluded.source_url, verified = true;

-- Početne vrijednosti za 2023. i 2024. te za studije kojih nema u natječaju MEF-a
-- nemaju izvor. Vrijednost koju je netko već ispravio ili potvrdio se ne dira.
update public.pragovi p set prag = null, verified = false, source = null
from (values
  ('mef_zg__medicina', 2024, 661), ('mef_zg__medicina', 2023, 648),
  ('mef_zg__sanitarno', 2025, 538), ('mef_zg__sanitarno', 2024, 542),
  ('mef_zg__medlab', 2025, 482), ('mef_zg__medlab', 2024, 478),
  ('sfzg__dentalna', 2024, 642), ('kif__kineziologija', 2024, 471),
  ('afz__arhitektura', 2024, 638), ('afz__arhitektura', 2023, 632),
  ('adu__gluma', 2024, 698), ('medri__medicina', 2024, 618)
) as v(id, godina, prag)
where p.studij_id = v.id and p.godina = v.godina and p.prag = v.prag
  and p.source_url is null and p.last_verified_at is null;

-- ─── MEF Zagreb ─────────────────────────────────────────────────────────────
update public.studiji set
  opis = 'Prijemni ispit ima 120 pitanja: 40 iz biologije, 40 iz kemije i 40 iz fizike, ukupno do 600 bodova. Razredbeni prag je 305 bodova (50,83 %) ukupno i 40 % iz svakog predmeta. Prijemni nosi 60 % ukupnih bodova.',
  kalk = '{"ocjene_max":160,"polja":[{"id":"hrv","label":"Hrvatski (A)","razina":"A","max":80},{"id":"mat","label":"Matematika (A)","razina":"A","max":80},{"id":"eng","label":"Strani jezik (A)","razina":"A","max":80}],"posebno":{"label":"Prijemni (bio + kem + fiz)","max":600,"napomena":"Unesi ukupan % riješenosti prijemnog. Prag: najmanje 305 od 600 bodova (50,83 %) i 40 % iz svakog predmeta. Kao strani jezik vrednuje se engleski."}}'::jsonb
where id = 'mef_zg__medicina';

-- Natječaj MEF-a za 2026./2027. ima samo studij medicine. Retci ostaju jer na njih
-- upućuju spremljeni ciljevi i podsjetnici korisnika, ali se više ne prikazuju.
alter table public.studiji add column if not exists u_natjecaju boolean not null default true;
comment on column public.studiji.u_natjecaju is 'false = studija nema u službenom natječaju; studiji_view ga ne prikazuje';
update public.studiji set u_natjecaju = false where id in ('mef_zg__sanitarno', 'mef_zg__medlab');
update public.user_target_studiji set active = false, archived_at = now(), archived_reason = 'nije_u_natjecaju'
 where active and studij_id in ('mef_zg__sanitarno', 'mef_zg__medlab');
update public.reminders set status = 'canceled'
 where status = 'active' and studij_id in ('mef_zg__sanitarno', 'mef_zg__medlab');

do $$
begin
  -- Isti pogled, samo s uvjetom: popis kolona ostaje onaj iz postojeće baze.
  if pg_get_viewdef('public.studiji_view'::regclass) not like '%u_natjecaju%' then
    -- Bez with (…) bi se izgubile postavke pogleda, npr. security_invoker.
    execute 'create or replace view public.studiji_view'
      || coalesce((select ' with (' || array_to_string(c.reloptions, ', ') || ')' from pg_class c where c.oid = 'public.studiji_view'::regclass), '') || ' as '
      || rtrim(pg_get_viewdef('public.studiji_view'::regclass), E'; \n') || ' where s.u_natjecaju';
  end if;
end $$;

-- ─── VEF ────────────────────────────────────────────────────────────────────
-- Natječaj nema provjeru psihomotorike. Boduje se bolji od tri izborna predmeta, što
-- kalk ne može izraziti, pa formula ostaje prazna.
update public.studiji set
  tip_upisa = 'matura', tip_upisa_label = 'Matura', predmeti = array['Biologija','Fizika','Kemija'],
  opis = 'Upis prema uspjehu u srednjoj školi (do 370 bodova) i državnoj maturi: Hrvatski do 150, Matematika (viša razina) do 50, strani ili klasični jezik (viša razina) do 100 te Biologija, Fizika ili Kemija do 300 bodova. Uvjet su najmanje dvije godine nastave biologije, fizike i kemije.',
  napomena = 'Boduje se jedan od predmeta Biologija, Fizika ili Kemija, onaj s boljim rezultatom. Potrebna je i potvrda liječnika školske medicine. Dodatne provjere nema.',
  ispit = null, ispit_iso = null, kalk = null
where id = 'vef__vet';

-- ─── AF Zagreb ──────────────────────────────────────────────────────────────
-- Osnovna razina Matematike boduje se s 1,6 puta manje, zato je polje označeno s (A).
update public.studiji set
  opis = 'Dodatna provjera ima tri testa: likovne i grafičke sposobnosti, percepcija prostora i opća kultura, svaki do 200 bodova. Za upis je potrebno najmanje 250 od 600 bodova ukupno na sva tri testa. Provjera nosi 60 % ukupnih bodova.',
  trajanje_god = 3, predmeti = array['Prostorno mišljenje','Matematika'],
  kalk = '{"ocjene_max":150,"polja":[{"id":"hrv","label":"Hrvatski (A)","razina":"A","max":25},{"id":"mat","label":"Matematika (A)","razina":"A","max":200},{"id":"lik","label":"Likovna umjetnost","razina":"izb","max":25}],"posebno":{"label":"Dodatna provjera (likovno + prostor + kultura)","max":600,"napomena":"Unesi ukupan % na tri testa. Prag: najmanje 250 od 600 bodova. Likovna umjetnost nije uvjet, ali donosi bodove."}}'::jsonb
where id = 'afz__arhitektura';

-- ─── SFZG ───────────────────────────────────────────────────────────────────
update public.studiji set
  predmeti = array['Biologija','Fizika','Kemija','Psihomotorika'],
  opis = 'Upis prema uspjehu u srednjoj školi, državnoj maturi i testu psihomotorike. Uvjet su položeni Hrvatski, Matematika i Engleski (viša razina) te Biologija, Fizika i Kemija. Test psihomotorike nosi do 100 bodova, a prag je 15.',
  napomena = 'Prijava za test psihomotorike podnosi se Fakultetu, odvojeno od prijave na studij.',
  kalk = '{"ocjene_max":220,"polja":[{"id":"hrv","label":"Hrvatski (A)","razina":"A","max":100},{"id":"mat","label":"Matematika (A)","razina":"A","max":40},{"id":"eng","label":"Strani jezik (A)","razina":"A","max":90},{"id":"bio","label":"Biologija","razina":"izb","max":150},{"id":"fiz","label":"Fizika","razina":"izb","max":150},{"id":"kem","label":"Kemija","razina":"izb","max":150}],"posebno":{"label":"Test psihomotorike","max":100,"napomena":"Unesi % na testu psihomotorike. Prag: najmanje 15 od 100 bodova. Kao strani jezik vrednuje se engleski."}}'::jsonb
where id = 'sfzg__dentalna';

-- ─── KIF ────────────────────────────────────────────────────────────────────
update public.studiji set
  predmeti = array['Plivanje','Motorička znanja'],
  opis = 'Razredbeni ispit ima provjeru plivanja i provjeru motoričkih znanja iz devet sportova, do 450 bodova. Prag je 162 boda. Tko ne zadovolji na plivanju, ne nastavlja postupak.',
  napomena = 'Vrhunski sportaši I. i II. kategorije polažu samo provjeru plivanja.'
where id = 'kif__kineziologija';

-- ─── Rijeka ─────────────────────────────────────────────────────────────────
-- Natječaj Sveučilišta u Rijeci ne navodi bodovanje za Medicinu, a drugi službeni
-- izvor nije pronađen.
update public.studiji set
  opis = 'Upis prema uspjehu u srednjoj školi i državnoj maturi. Bodovanje još nije potvrđeno na službenom izvoru.',
  napomena = 'Uvjete provjeri na stranicama Medicinskog fakulteta u Rijeci i u sustavu za prijavu na studije.',
  tip_upisa = 'matura', tip_upisa_label = 'Matura', ispit = null, ispit_iso = null, kalk = null
where id = 'medri__medicina';

update public.studiji set
  tip_upisa = 'elim_test', tip_upisa_label = 'Matura + test psihomotorike', ispit = 'Test psihomotorike — 30. lipnja 2026', ispit_iso = '2026-06-30',
  napomena = 'Tko ne pristupi testu, nema pravo upisa. Prag je 45 od 150 bodova na testu.',
  opis = 'Upis prema uspjehu u srednjoj školi (15 %), državnoj maturi (75 %) i testu psihomotoričkih sposobnosti (10 %). Biologija, Fizika i Kemija nose po 20 %.',
  predmeti = array['Biologija','Fizika','Kemija','Psihomotorika'],
  kalk = '{"ocjene_max":150,"polja":[{"id":"hrv","label":"Hrvatski (A)","razina":"A","max":50},{"id":"mat","label":"Matematika (A)","razina":"A","max":50},{"id":"eng","label":"Strani jezik (A)","razina":"A","max":50},{"id":"bio","label":"Biologija","razina":"izb","max":200},{"id":"fiz","label":"Fizika","razina":"izb","max":200},{"id":"kem","label":"Kemija","razina":"izb","max":200}],"posebno":{"label":"Test psihomotoričkih sposobnosti","max":100,"napomena":"Unesi % na testu psihomotorike."}}'::jsonb
where id = 'medri__dentalna';

-- ─── Datumi iz natječaja za 2026./2027. ─────────────────────────────────────
update public.studiji set prijava_od = '7. travnja 2026', prijava_do = '8. lipnja 2026', prijava_do_iso = '2026-06-08', ispit = '3. srpnja 2026'
where id = 'mef_zg__medicina';
update public.studiji set prijava_od = '11. svibnja 2026', prijava_do = '29. svibnja 2026', prijava_do_iso = '2026-05-29', ispit = '29. lipnja 2026', ispit_iso = '2026-06-29'
where id = 'sfzg__dentalna';
update public.studiji set ispit = '30. lipnja i 1. srpnja 2026', ispit_iso = '2026-06-30'
where id = 'kif__kineziologija';
update public.studiji set prijava_od = '18. svibnja 2026', prijava_do = '5. lipnja 2026', prijava_do_iso = '2026-06-05', ispit = '27. lipnja 2026'
where id = 'afz__arhitektura';

commit;
