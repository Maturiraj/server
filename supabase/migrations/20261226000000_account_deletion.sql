-- Brisanje računa i izvoz podataka.
--
-- Račun se briše jednom naredbom nad auth.users (Auth Admin API). Sve ispod
-- izvršava se u istoj transakciji: ili nestane cijeli račun ili ništa.
begin;

-- 1) Tri veze na auth.users nisu imale pravilo, pa su blokirale brisanje računa
--    koji je pregledavao pragove. Podaci o pragovima ostaju, bez osobe.
do $$
declare
  v_link record;
  v_name text;
begin
  for v_link in
    select * from (values
      ('public.pragovi_staging'::regclass, 'reviewed_by'),
      ('public.pragovi_audit'::regclass,   'changed_by'),
      ('public.pragovi'::regclass,         'last_verified_by')
    ) as t(tbl, col)
  loop
    -- Naziv ograničenja na postojećoj bazi može biti drugačiji od zadanog.
    for v_name in
      select c.conname from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and c.conkey = array[a.attnum]
      where c.contype = 'f' and c.conrelid = v_link.tbl
        and c.confrelid = 'auth.users'::regclass and a.attname = v_link.col
    loop
      execute format('alter table %s drop constraint %I', v_link.tbl, v_name);
    end loop;
    execute format(
      'alter table %s add constraint %I foreign key (%I) references auth.users(id) on delete set null',
      v_link.tbl, (select relname from pg_class where oid = v_link.tbl) || '_' || v_link.col || '_fkey', v_link.col);
  end loop;
end $$;

-- 2) Ono što ON DELETE ne može: prazna obitelj, tuđi poziv na email obrisanog
--    računa i događaji koji ostaju u statistici.
create or replace function public.clean_up_deleted_account() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_family uuid;
begin
  select m.family_id into v_family from public.family_members m where m.user_id = old.id;
  if v_family is not null then
    -- Isti redoslijed zaključavanja kao remove_family_member.
    perform 1 from public.family_accounts f where f.id = v_family for update;
    delete from public.family_members m where m.user_id = old.id;
    delete from public.family_accounts f
     where f.id = v_family
       and not exists (select 1 from public.family_members m where m.family_id = f.id);
  end if;

  -- Neprihvaćen poziv roditelja sadrži email i ime, a veze na račun još nema.
  if nullif(btrim(old.email), '') is not null then
    delete from public.parent_children pc
     where pc.child_id is null and lower(btrim(pc.child_email)) = lower(btrim(old.email));
  end if;

  -- user_id briše ON DELETE SET NULL; bez ovoga bi oznaka sesije i dalje
  -- povezivala događaje iste osobe, i one prije prijave.
  update public.analytics_events e
     set session_id = 'obrisan-racun', meta = '{}'::jsonb, url = null, referrer = null
   where e.user_id = old.id
      or (e.user_id is null and e.session_id in (
           select o.session_id from public.analytics_events o where o.user_id = old.id));
  update public.paywall_events e set metadata = '{}'::jsonb where e.user_id = old.id;

  -- Okidač nad pragovima u audit kopira cijeli redak, pa i id administratora.
  update public.pragovi set last_verified_by = null where last_verified_by = old.id;
  update public.pragovi_audit
     set old_values = old_values - 'last_verified_by', new_values = new_values - 'last_verified_by'
   where old.id::text in (old_values ->> 'last_verified_by', new_values ->> 'last_verified_by');

  return old;
end $$;

revoke all on function public.clean_up_deleted_account() from public, anon, authenticated;

drop trigger if exists on_auth_user_deleted on auth.users;
create trigger on_auth_user_deleted
  before delete on auth.users
  for each row execute function public.clean_up_deleted_account();

-- 3) Izvoz čita poslužitelj, uvijek po id-u prijavljenog korisnika. Nove tablice
--    se ne izlažu same (config.toml), pa pravo mora biti izričito.
grant select on
  public.ab_assignments, public.account_roles, public.activity_events, public.ai_briefings,
  public.ai_rate_limit, public.ai_usage_events, public.ai_usage_monthly, public.ai_usage_reservations,
  public.analytics_events, public.chapter_progress, public.checklist_config, public.checklist_progress,
  public.discere_answer_events, public.discere_sim_state, public.family_accounts, public.family_invite_log,
  public.family_invites, public.family_members, public.game_question_reports, public.game_sessions,
  public.game_user_migrations, public.learning_attempt_events, public.parent_children,
  public.parent_preferences, public.paywall_events, public.plan_weeks, public.prijemni_events,
  public.profiles, public.push_subscriptions, public.reminders, public.sim_progress,
  public.simulator_attempts, public.simulator_sessions, public.study_plans, public.subscriptions,
  public.user_compare_sets, public.user_concept_mastery, public.user_predmet_progress,
  public.user_prijemni_scores, public.user_target_studiji
to service_role;

commit;
