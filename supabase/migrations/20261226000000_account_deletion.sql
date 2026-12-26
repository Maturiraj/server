-- Brisanje računa i izvoz podataka.
--
-- Račun se briše jednom naredbom nad auth.users (Auth Admin API). Sve ispod
-- izvršava se u istoj transakciji: ili nestane cijeli račun ili ništa.
begin;

-- 1) Veza bez pravila blokira brisanje računa. Podaci o pragovima ostaju bez osobe, a
--    osobni se brišu s računom. Naziv i odredište veze ostaju kakvi jesu, jer se na
--    postojećoj bazi razlikuju od zadanih (npr. subscriptions vodi na profiles).
do $$
declare
  v_link record;
  v_rest text;
begin
  for v_link in
    select c.conname, c.conrelid::regclass as tbl, a.attname as col, c.confrelid::regclass as target, f.attname as target_col, t.rule
    from (values
      ('pragovi_staging', 'reviewed_by',      'set null'),
      ('pragovi_audit',   'changed_by',       'set null'),
      ('pragovi',         'last_verified_by', 'set null'),
      ('profiles',        'parent_id',        'set null'),
      ('profiles',        'id',               'cascade'),
      ('subscriptions',   'user_id',          'cascade')
    ) as t(tbl, col, rule)
    join pg_constraint c on c.conrelid = to_regclass('public.' || t.tbl) and c.contype = 'f'
      and c.confrelid in ('auth.users'::regclass, 'public.profiles'::regclass)
    join pg_attribute a on a.attrelid = c.conrelid and c.conkey = array[a.attnum] and a.attname = t.col
    join pg_attribute f on f.attrelid = c.confrelid and c.confkey = array[f.attnum]
    where c.confdeltype <> case t.rule when 'cascade' then 'c' else 'n' end
  loop
    execute format('alter table %s drop constraint %I', v_link.tbl, v_link.conname);
    execute format('alter table %s add constraint %I foreign key (%I) references %s (%I) on delete %s',
      v_link.tbl, v_link.conname, v_link.col, v_link.target, v_link.target_col, v_link.rule);
  end loop;

  -- Nepoznata veza: bolje da padne ova migracija nego brisanje računa. Gledaju se i
  -- veze na tablice koje se brišu s računom te "set null" nad obaveznim stupcem.
  with recursive deleted(tbl) as (
    select unnest(array['auth.users', 'public.profiles']::regclass[])::oid
    union
    select c.conrelid from pg_constraint c join deleted d on c.confrelid = d.tbl where c.contype = 'f' and c.confdeltype = 'c'
  )
  select string_agg(distinct format('%s (%s)', c.conrelid::regclass, c.conname), ', ') into v_rest
  from pg_constraint c join deleted d on c.confrelid = d.tbl
  where c.contype = 'f' and (
    (c.confdeltype in ('a', 'r') and (c.confrelid in ('auth.users'::regclass, 'public.profiles'::regclass) or c.conrelid not in (select tbl from deleted)))
    or (c.confdeltype = 'n' and exists (select 1 from pg_attribute a where a.attrelid = c.conrelid and a.attnum = any (c.conkey) and a.attnotnull)));
  if v_rest is not null then raise exception 'Veze bez pravila brisanja: %', v_rest; end if;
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
