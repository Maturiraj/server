-- Jedinstven zapis pokušaja: sim_progress prima i vježbe iz skripti, igre i prijemnih,
-- a user_predmet_progress se iz njega izračunava za učenika, roditelje i medicinar.
begin;

-- Ishod po zadatku smije biti samo { oznaka: true | false | null }; null = ručno ocjenjivanje.
create function public.question_results_valid(p jsonb) returns boolean
language sql immutable parallel safe set search_path = pg_catalog as $$
  select p is null or (jsonb_typeof(p) = 'object'
    and (select count(*) <= 500 and coalesce(bool_and(
           key ~ '^[A-Za-z0-9_.,:-]{1,64}$' and jsonb_typeof(value) in ('boolean', 'null')), true)
         from jsonb_each(case when jsonb_typeof(p) = 'object' then p else '{}'::jsonb end)))
$$;

alter table public.sim_progress
  add column source           text not null default 'ispit' check (source in ('ispit', 'skripta', 'igra', 'prijemni')),
  -- Stupci koje ruta za ocjenjivanje i lib/discere/progress.js već šalju.
  add column result_version   smallint,
  add column score_pct        numeric(6,3) check (score_pct between 0 and 100),
  add column earned_points    numeric(8,2),
  add column max_points       numeric(8,2),
  add column manual_pending   boolean not null default false,
  add column unanswered       jsonb not null default '[]'::jsonb,
  add column flagged          jsonb not null default '[]'::jsonb,
  add column question_results jsonb,
  -- true smije upisati samo poslužitelj; vidi politiku ispod.
  add column verified         boolean not null default false,
  add constraint sim_progress_points_valid check (earned_points >= 0 and earned_points <= max_points),
  add constraint sim_progress_question_results_valid check (public.question_results_valid(question_results)),
  -- Novi izvori moraju imati ključ pokušaja, a vježba se ne smije brojiti kao ispit.
  add constraint sim_progress_source_valid check (
    source = 'ispit' or (attempt_id is not null and (source = 'prijemni' or not exam_mode)));

drop policy if exists "sim_progress insert own" on public.sim_progress;
create policy "sim_progress insert own" on public.sim_progress
  for insert with check (auth.uid() = user_id and not verified);
-- Pokušaj se ne mijenja ni ne briše, osim s računom.
revoke update, delete, truncate on public.sim_progress from anon, authenticated;
grant select, insert on public.sim_progress to service_role;

-- Službeni rezultat je jedan po učeniku i ispitu; ponovljeni ispit je vježba.
-- Pri uvođenju su svi zapisi nepotvrđeni, pa indeks ne može pasti na postojećim podacima.
create unique index sim_progress_official_uidx on public.sim_progress (user_id, subject, exam_key)
  where verified and exam_mode and source = 'ispit';

-- Vrijeme određuje baza; samo poslužitelj smije upisati stariji pokušaj.
create function public.stamp_created_at() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if current_user in ('anon', 'authenticated') then new.created_at := now(); end if;
  return new;
end $$;
create trigger trg_sim_progress_stamp before insert on public.sim_progress
  for each row execute function public.stamp_created_at();
create trigger trg_discere_answer_stamp before insert on public.discere_answer_events
  for each row execute function public.stamp_created_at();

-- Preglednik i poslužitelj mogu isti pokušaj spremati istodobno: drugi čeka i vidi prvi.
create function public.lock_attempt() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  perform pg_advisory_xact_lock(hashtext(new.user_id::text), hashtext(new.attempt_id));
  return new;
end $$;
-- Okidači idu abecedno, pa je ovaj prije trg_sim_progress_verified.
create trigger trg_sim_progress_lock before insert on public.sim_progress
  for each row when (new.attempt_id is not null) execute function public.lock_attempt();

-- Preglednik je isti pokušaj možda već spremio sam; potvrđeni zapis ga zamjenjuje.
create function public.replace_unverified_attempt() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_subject text;
begin
  delete from public.sim_progress s where s.user_id = new.user_id and s.attempt_id = new.attempt_id and not s.verified
      -- Vježba ne smije obrisati stari ispit; svjež je rezervni upis istog ponavljanja.
      and (new.exam_mode or not s.exam_mode or s.created_at > now() - interval '1 day')
    returning s.subject into v_subject;
  if v_subject <> new.subject then
    perform public.try_refresh_predmet_progress(new.user_id, public.derive_predmet_from_subject(v_subject));
  end if;
  return new;
end $$;
revoke all on function public.replace_unverified_attempt() from public, anon, authenticated, service_role;
create trigger trg_sim_progress_verified before insert on public.sim_progress
  for each row when (new.verified and new.attempt_id is not null) execute function public.replace_unverified_attempt();

-- Naziv je prva riječ naziva predmeta, malim slovima, kako ga traže medicinar i roditelji.
create or replace function public.derive_predmet_from_subject(subj text)
returns text language sql immutable set search_path = pg_catalog as $$
  select case split_part(subj, '-', 1)
    when 'mat' then 'matematika' when 'hrv' then 'hrvatski' when 'eng' then 'engleski'
    when 'bio' then 'biologija'  when 'kem' then 'kemija'   when 'fiz' then 'fizika'
    when 'inf' then 'informatika' when 'pov' then 'povijest' when 'geo' then 'geografija'
    when 'soc' then 'sociologija' when 'psi' then 'psihologija' when 'pig' then 'politika'
    when 'fil' then 'filozofija' when 'log' then 'logika'   when 'eti' then 'etika'
    when 'vje' then 'vjeronauk'  when 'lik' then 'likovna'  when 'gla' then 'glazbena'
    when 'nje' then 'njemački'   when 'fra' then 'francuski' when 'tal' then 'talijanski'
    when 'spn' then 'španjolski' when 'lat' then 'latinski' when 'grk' then 'grčki'
  end
$$;

-- Računa cijeli redak predmeta iz zapisa, umjesto da pribraja: ponovljen poziv ne mijenja broj.
-- Uzima zadnjih 1000 pokušaja, da trajanje ne raste s poviješću.
create function public.refresh_predmet_progress(p_user uuid, p_predmet text) returns void
language plpgsql security definer set search_path = pg_catalog as $$
begin
  with attempts as materialized (
    select s.source, s.exam_mode, s.pct::numeric as pct, s.created_at, s.topic_breakdown,
           greatest(s.total, 0)::numeric as total, least(greatest(s.correct, 0), greatest(s.total, 0))::numeric as correct
    from public.sim_progress s
    where s.user_id = p_user and public.derive_predmet_from_subject(s.subject) = p_predmet
    order by s.created_at desc limit 1000
  ), exams as (
    select a.pct, a.created_at from attempts a where a.exam_mode
    union all
    select case when b.value ->> 'pct' ~ '^[0-9]{1,3}([.][0-9]+)?$' then least((b.value ->> 'pct')::numeric, 100) end,
           coalesce(t.finished_at, t.created_at)
    from public.simulator_attempts t
    cross join lateral jsonb_each(case when jsonb_typeof(t.breakdown) = 'object' then t.breakdown else '{}'::jsonb end) b
    where t.user_id = p_user and t.status = 'completed'
      and coalesce(public.derive_predmet_from_subject(b.key), b.key) = p_predmet
  ), answers as (
    select e.is_correct, e.topic, e.created_at from public.discere_answer_events e
    where e.user_id = p_user and public.derive_predmet_from_subject(e.subject) = p_predmet
    order by e.created_at desc limit 1000
  ), practice as (
    select a.correct, a.total, a.created_at from attempts a where not a.exam_mode
    union all
    select e.is_correct::int, 1, e.created_at from answers e
  ), topics as (
    -- Samo { correct, total }, u broju ocijenjenih zadataka. Zapis u bodovima { earned, possible }
    -- broji i neocijenjene eseje kao nulu, pa iz njega slaba tema ne smije nastati.
    select t.key as topic, (t.value ->> 'correct')::numeric as good, (t.value ->> 'total')::numeric as total
    from attempts a
    cross join lateral jsonb_each(case when jsonb_typeof(a.topic_breakdown) = 'object' then a.topic_breakdown else '{}'::jsonb end) t
    where length(t.key) <= 80 and case when t.value ->> 'correct' ~ '^[0-9]{1,6}$' and t.value ->> 'total' ~ '^[0-9]{1,6}$'
      then (t.value ->> 'total')::integer > 0 else false end
    union all
    select e.topic, e.is_correct::int, 1 from answers e where e.topic is not null
  ), weak as (
    -- Prag od pet zadataka vrijedi za zbroj svih pokušaja, a ne za pojedini upis.
    select t.topic, sum(t.total) as attempts, sum(least(t.good, t.total)) as good
    from topics t group by t.topic having sum(t.total) >= 5
    order by sum(least(t.good, t.total)) / sum(t.total), sum(t.total) desc, t.topic limit 20
  )
  insert into public.user_predmet_progress as p
    (user_id, predmet, vjezbe_total_attempts, vjezbe_correct, vjezbe_accuracy,
     simulator_attempts_count, simulator_best_score, simulator_last_score, weak_topics, last_activity_at, updated_at)
  select p_user, p_predmet,
    least(v.total, 2147483647)::integer, least(v.correct, 2147483647)::integer, round(100 * v.correct / nullif(v.total, 0), 2),
    (select count(*) from exams), (select max(e.pct) from exams e),
    (select e.pct from exams e where e.pct is not null order by e.created_at desc limit 1),
    coalesce((select jsonb_agg(jsonb_build_object('topic', w.topic, 'attempts', w.attempts, 'correct', w.good,
      'accuracy', round(100 * w.good / w.attempts, 1)) order by w.good / w.attempts, w.attempts desc, w.topic) from weak w), '[]'::jsonb),
    greatest(v.latest, (select max(e.created_at) from exams e)), now()
  from (select coalesce(sum(x.total), 0) as total, coalesce(sum(x.correct), 0) as correct, max(x.created_at) as latest from practice x) v
  on conflict (user_id, predmet) do update set
    vjezbe_total_attempts = excluded.vjezbe_total_attempts, vjezbe_correct = excluded.vjezbe_correct,
    vjezbe_accuracy = excluded.vjezbe_accuracy, simulator_attempts_count = excluded.simulator_attempts_count,
    simulator_best_score = excluded.simulator_best_score, simulator_last_score = excluded.simulator_last_score,
    weak_topics = excluded.weak_topics, last_activity_at = greatest(p.last_activity_at, excluded.last_activity_at), updated_at = now();
end $$;
revoke all on function public.refresh_predmet_progress(uuid, text) from public, anon, authenticated, service_role;

-- Zbroj se može ponovno izračunati, pokušaj ne; zato kvar ili čekanje zbroja ne ruši upis.
create function public.try_refresh_predmet_progress(p_user uuid, p_predmet text) returns void
language plpgsql security definer set search_path = pg_catalog set lock_timeout = '500ms' as $$
begin
  -- Istek vremena se niže hvata, pa jedna naredba smije na zbrojeve potrošiti najviše 2 s.
  if p_user is null or p_predmet is null or clock_timestamp() > statement_timestamp() + interval '2 s' then return; end if;
  -- Dva istodobna pokušaja: drugi čeka i vidi prvi.
  perform pg_advisory_xact_lock(hashtext('predmet_progress'), hashtext(p_user::text || p_predmet));
  perform public.refresh_predmet_progress(p_user, p_predmet);
-- others ne obuhvaća istek vremena naredbe.
exception when query_canceled or others then
  raise warning 'predmet_progress: %', sqlstate;
end $$;
revoke all on function public.try_refresh_predmet_progress(uuid, text) from public, anon, authenticated, service_role;

-- Jednom po naredbi i uvijek istim redoslijedom, i kad naredba upiše više redaka.
create function public.sync_attempt_progress() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  r record;
begin
  for r in select distinct n.user_id, public.derive_predmet_from_subject(n.subject) as predmet from new_rows n order by 1, 2 loop
    perform public.try_refresh_predmet_progress(r.user_id, r.predmet);
  end loop;
  return null;
end $$;
revoke all on function public.sync_attempt_progress() from public, anon, authenticated, service_role;
create trigger trg_sim_progress_sync after insert on public.sim_progress
  referencing new table as new_rows for each statement execute function public.sync_attempt_progress();

-- Stari okidači prelaze na isti izračun. Dosadašnji je brisao teme s manje od pet odgovora
-- pri svakom upisu, pa se nijedna nije mogla skupiti.
drop trigger if exists trg_discere_answer_sync on public.discere_answer_events;
create trigger trg_discere_answer_sync after insert on public.discere_answer_events
  referencing new table as new_rows for each statement execute function public.sync_attempt_progress();
drop function public.sync_discere_progress();

create or replace function public.sync_simulator_progress() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_key text;
begin
  if new.status = 'completed' and jsonb_typeof(new.breakdown) = 'object' then
    for v_key in select distinct coalesce(public.derive_predmet_from_subject(k), k) from jsonb_object_keys(new.breakdown) k
        where length(k) <= 40 order by 1 limit 12 loop
      perform public.try_refresh_predmet_progress(new.user_id, v_key);
    end loop;
  end if;
  return new;
end $$;

-- Ima li zapis barem jedan neprazan odgovor.
create function public.has_answers(p jsonb) returns boolean
language sql immutable parallel safe set search_path = pg_catalog as $$
  -- I unutar složenog odgovora, npr. zadatka s nekoliko praznina.
  select jsonb_typeof(p) = 'object' and jsonb_path_exists(p,
    'strict $.** ? (@.type() == "number" || @.type() == "boolean" || (@.type() == "string" && @ like_regex "[^[:space:]]"))')
$$;

-- Potvrđuje ispit spremljen prije uvođenja potvrde, nakon što poslužitelj ponovno ocijeni
-- spremljene odgovore. Datum, odgovori i ostali zapisi se ne mijenjaju. Vraća ishod:
--   confirmed, already_verified (bez promjene), not_found, not_exam, no_answers,
--   too_recent (mlađi od dana: preglednik ga možda još šalje pod starim ključem),
--   not_first (stariji zapis istog ispita ima odgovore), official_exists, key_taken
create function public.confirm_legacy_attempt(
  p_id uuid, p_pct integer, p_correct integer, p_total integer, p_grade text,
  p_topic_breakdown jsonb, p_question_results jsonb,
  p_earned_points numeric default null, p_max_points numeric default null
) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_row public.sim_progress%rowtype;
  v_key text;
begin
  if p_pct is null or p_correct is null or p_total is null or p_question_results is null then
    raise exception 'ATTEMPT_RESULT_REQUIRED' using errcode = '22023';
  end if;
  select s.* into v_row from public.sim_progress s where s.id = p_id;
  if not found then return 'not_found'; end if;

  -- Ista brava kao lock_attempt, da nova predaja istog ispita ne prođe istodobno.
  v_key := 'exam:' || v_row.subject || ':' || v_row.exam_key;
  perform pg_advisory_xact_lock(hashtext(v_row.user_id::text), hashtext(v_key));
  select s.* into v_row from public.sim_progress s where s.id = p_id for update;
  if not found then return 'not_found'; end if;
  if v_row.verified then return 'already_verified'; end if;
  if v_row.source <> 'ispit' or not v_row.exam_mode then return 'not_exam'; end if;
  if not public.has_answers(v_row.answers) then return 'no_answers'; end if;
  if v_row.created_at > now() - interval '1 day' then return 'too_recent'; end if;

  if exists (select 1 from public.sim_progress s
              where s.user_id = v_row.user_id and s.subject = v_row.subject and s.exam_key = v_row.exam_key
                and s.verified and s.exam_mode and s.source = 'ispit') then
    return 'official_exists';
  end if;
  if exists (select 1 from public.sim_progress s
              where s.user_id = v_row.user_id and s.subject = v_row.subject and s.exam_key = v_row.exam_key
                and s.exam_mode and s.source = 'ispit' and public.has_answers(s.answers)
                and (s.created_at, s.id) < (v_row.created_at, v_row.id)) then
    return 'not_first';
  end if;
  if exists (select 1 from public.sim_progress s
              where s.user_id = v_row.user_id and s.attempt_id = v_key and s.id <> p_id) then
    return 'key_taken';
  end if;

  update public.sim_progress s set
    pct = p_pct, correct = p_correct, total = p_total, grade = p_grade,
    topic_breakdown = coalesce(p_topic_breakdown, '{}'::jsonb), question_results = p_question_results,
    earned_points = p_earned_points, max_points = p_max_points,
    -- Ništa iz preglednika ne ostaje u potvrđenom rezultatu.
    score_pct = p_pct, result_version = null, unanswered = '[]'::jsonb,
    manual_pending = jsonb_path_exists(p_question_results, '$.* ? (@ == null)'),
    attempt_id = v_key, verified = true
  where s.id = p_id;
  perform public.try_refresh_predmet_progress(v_row.user_id, public.derive_predmet_from_subject(v_row.subject));
  return 'confirmed';
end $$;
revoke all on function public.confirm_legacy_attempt(uuid, integer, integer, integer, text, jsonb, jsonb, numeric, numeric) from public, anon, authenticated;
grant execute on function public.confirm_legacy_attempt(uuid, integer, integer, integer, text, jsonb, jsonb, numeric, numeric) to service_role;

-- Zbroj pišu samo okidači; učenik ga čita, ali ga ne može prepraviti.
drop policy if exists "progress_write_own" on public.user_predmet_progress;
revoke insert, update, delete, truncate on public.user_predmet_progress from anon, authenticated;

-- Roditelj dobiva samo postotke, i to preko poslužitelja. Izravan pristup bi mu dao i slabe
-- teme te odgovore iz simulatora.
drop policy if exists "parent_read_child_predmet_progress" on public.user_predmet_progress;
drop policy if exists "parent_read_child_simulator_attempts" on public.simulator_attempts;

commit;
