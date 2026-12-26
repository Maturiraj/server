import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { novaBaza } from './nova-baza.mjs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Izvršava CIJELI lanac migracija, pa brisanje provjerava nad stvarnom shemom.
const dir = resolve(process.cwd(), 'supabase/migrations')
const THIS = '20261226000000_account_deletion.sql'
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const ANA = id(1), MAMA = id(2), LUKA = id(3), TATA = id(4), FAMILY = id(90), SOLO = id(91)

let db
const rows = async (sql, params) => (await db.query(sql, params)).rows

// Sve kolone koje vode na račun, izravno ili preko profila.
const links = () => rows(`
  select c.conrelid::regclass::text as tbl, a.attname as col, c.confdeltype as rule
  from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
  where c.contype = 'f' and c.confrelid in ('auth.users'::regclass, 'profiles'::regclass) order by 1, 2`)

// Po jedan redak u svakoj tablici povezanoj s korisnikom.
const seed = u => `
  insert into ab_assignments (experiment_id, user_id, variant) values ('test', '${u}', 'a');
  insert into account_deletion_codes (user_id, expires_at) values ('${u}', now());
  insert into account_requests (user_id, request_type, processed_by) values ('${u}', 'export', '${u}');
  insert into activity_events (user_id, section) values ('${u}', 's');
  insert into ai_briefings (user_id, week_of, summary, priorities) values ('${u}', '2026-01-05', 's', '[]');
  with c as (insert into ai_conversations (user_id, subject) values ('${u}', 'bio') returning id)
    insert into ai_messages (conversation_id, user_id, role, content) select id, '${u}', 'user', 'pitanje' from c;
  insert into ai_rate_limit (user_id, route) values ('${u}', 'r');
  insert into ai_usage_events (request_id, user_id, period, feature, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, actual_microusd, price_version)
    values (gen_random_uuid(), '${u}', '2026-01-01', 'f', 'm', 1, 1, 0, 0, 1, 'v');
  insert into ai_usage_monthly (user_id, period) values ('${u}', '2026-01-01');
  insert into ai_usage_periods (user_id, period_start) values ('${u}', '2026-01-01');
  insert into ai_usage_reservations_legacy (idempotency_key, user_id, endpoint) values ('${u}', '${u}', 'tutor');
  insert into ai_usage_reservations (request_id, user_id, period, feature, model, reserved_microusd, expires_at)
    values (gen_random_uuid(), '${u}', '2026-01-01', 'f', 'm', 1, now());
  insert into analytics_events (session_id, user_id, event_name, meta, url) values ('ses-${u}', '${u}', 'e', '{"q":"x"}', '/a');
  insert into analytics_events (session_id, event_name, url) values ('ses-${u}', 'prije-prijave', '/b');
  insert into chapter_progress (user_id, subject, chapter) values ('${u}', 'bio', '1');
  insert into checklist_config (user_id) values ('${u}');
  insert into checklist_progress (user_id, item_id) values ('${u}', 'i');
  insert into discere_answer_events (user_id, subject, is_correct) values ('${u}', 'bio', true);
  insert into discere_sim_state (user_id, subject) values ('${u}', 'bio');
  insert into family_invite_log (user_id) values ('${u}');
  do $x$ begin -- tablice dolaze zasebnim PR-ovima
    if to_regclass('public.free_study_choice') is not null then insert into free_study_choice (user_id, studij_key) values ('${u}', 'k'); end if;
    if to_regclass('public.kb_reports') is not null then
      with a as (insert into kb_answers (subject, question, question_key, answer, state, writer, checker, agrees, calculation)
        values ('mat', 'pitanje', '${u}', 'o', 'odbijeno', 'a', 'b', true, 'nije_potreban') returning id)
      insert into kb_reports (answer_id, user_id) select id, '${u}' from a;
    end if;
  end $x$;
  insert into game_question_reports (user_id, question_id, reason) values ('${u}', 'q', 'other');
  insert into game_sessions (id, user_id, subject_id, recipe, seed, manifest, content_version, runtime_version)
    values (gen_random_uuid(), '${u}', 'hrv', 'quick_review', 1, '{}', '1', '1');
  insert into game_user_migrations (user_id, migration_version) values ('${u}', '1');
  insert into learning_attempt_events (user_id, subject_id, question_id, concept_id, mode, correct, evidence_weight, sequence)
    values ('${u}', 'hrv', 'q', 'c', 'exam', true, 1, 1);
  insert into parent_preferences (parent_id) values ('${u}');
  insert into paywall_events (user_id, event_type, metadata) values ('${u}', 'e', '{"q":"x"}');
  with p as (insert into study_plans (user_id) values ('${u}') returning id) insert into plan_weeks (plan_id) select id from p;
  insert into progress_log (user_id, plan_id, hours_spent) select '${u}', id, 1 from study_plans where user_id = '${u}';
  insert into plan_score_progress (user_id) values ('${u}');
  insert into privacy_audit_events (user_id, event_type) values ('${u}', 'export_requested');
  insert into privacy_consents (user_id, consent_type, version, status) values ('${u}', 'analytics', '1', 'accepted');
  insert into pro_trials (user_id, ends_at) values ('${u}', now() + interval '1 day');
  with n as (insert into user_notifications (user_id, category, title, body) values ('${u}', 'system', 'n', 't') returning id)
    insert into notification_deliveries (notification_id, user_id, channel) select id, '${u}', 'email' from n;
  insert into user_settings (user_id) values ('${u}') on conflict do nothing;
  insert into user_workspace_preferences (user_id) values ('${u}') on conflict do nothing;
  insert into prijemni_events (user_id, event_type) values ('${u}', 'e');
  insert into push_subscriptions (user_id, endpoint, p256dh, auth_key) values ('${u}', 'https://fcm.googleapis.com/fcm/send/${u}', 'B${'A'.repeat(86)}', '${'A'.repeat(22)}');
  insert into reminders (user_id, studij_id, tip, target_date) select '${u}', id, 'ispit', '2026-06-01' from studiji limit 1;
  insert into sim_progress (user_id, exam_key, pct) values ('${u}', 'k', 50);
  insert into simulator_attempts (user_id, predmeti, question_count, time_limit_s, question_ids, status, score_pct)
    values ('${u}', '{bio}', 1, 1, '{q}', 'completed', 50);
  insert into simulator_sessions (user_id, subject, simulator_id) values ('${u}', 'bio', 's');
  insert into subscriptions (user_id, status) values ('${u}', 'inactive');
  insert into user_compare_sets (user_id, name, studij_ids) values ('${u}', 'n', '{a,b}');
  insert into user_concept_mastery (user_id, subject_id, concept_id) values ('${u}', 'hrv', 'c');
  insert into user_predmet_progress (user_id, predmet) values ('${u}', 'mat') on conflict do nothing;
  insert into user_prijemni_scores (user_id) values ('${u}');
  insert into user_target_studiji (user_id, studij_id) select '${u}', id from studiji limit 1;
  insert into pragovi_staging (run_id, studij_naziv, godina, source, reviewed_by) values (gen_random_uuid(), 'n', 2026, 's', '${u}');
  insert into pragovi_audit (action, changed_by) values ('insert', '${u}');
  update pragovi set last_verified_by = '${u}' where id = (select id from pragovi where last_verified_by is null order by id limit 1);
`

beforeAll(async () => {
  db = await novaBaza()
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz default now(),
      raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable
      as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;
    create function auth.role() returns text language sql stable as $f$ select current_user::text $f$;
    create function auth.jwt() returns jsonb language sql stable as $f$ select '{}'::jsonb $f$;
  `)
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    if (file === THIS) {
      // Postojeća baza: iste veze bez pravila, a pretplata vodi na profil.
      await db.exec(`alter table profiles drop constraint profiles_id_fkey, add constraint profiles_id_fkey foreign key (id) references auth.users(id);
        alter table profiles add column if not exists parent_id uuid constraint profiles_parent_id_fkey references profiles(id);
        alter table subscriptions drop constraint subscriptions_user_id_fkey, add constraint subscriptions_user_id_fkey foreign key (user_id) references profiles(id);
        create schema druga; create table nepoznata (user_id uuid references profiles(id));
        create table posredna (id uuid references subscriptions(id));
        create table druga.shema (user_id uuid references auth.users(id));
        create table obavezna (user_id uuid not null references auth.users(id) on delete set null)`)
      for (const t of ['druga.shema', 'nepoznata', 'obavezna', 'posredna']) {
        await expect(db.exec(readFileSync(resolve(dir, file), 'utf8'))).rejects.toThrow(`Veze bez pravila brisanja: ${t}`)
        await db.exec(`rollback; drop table ${t}`)
      }
    }
    await db.exec(readFileSync(resolve(dir, file), 'utf8'))
  }
  // Starije tablice prava poslužitelja dobivaju iz zadanih prava Supabasea, a ne iz migracije.
  await db.exec(`grant select on account_requests, ai_conversations, ai_messages, ai_usage_periods, ai_usage_reservations_legacy,
    notification_deliveries, plan_score_progress, privacy_audit_events, privacy_consents, pro_trials, user_notifications,
    user_settings, user_workspace_preferences to service_role`)
  // Ponovljena primjena ne smije pasti.
  await db.exec(readFileSync(resolve(dir, THIS), 'utf8'))

  await db.exec(`
    insert into auth.users (id, email) values ('${ANA}', 'Ana@x.hr'), ('${MAMA}', 'mama@x.hr'), ('${LUKA}', 'luka@x.hr'), ('${TATA}', 'tata@x.hr');
    insert into ab_experiments (id, name, variants, weights) values ('test', 't', '{a}', '{100}') on conflict do nothing;
    insert into account_roles (user_id, role) values ('${ANA}', 'student'), ('${MAMA}', 'parent'), ('${LUKA}', 'student'), ('${TATA}', 'parent') on conflict do nothing;
    insert into family_accounts (id, created_by) values ('${FAMILY}', '${ANA}'), ('${SOLO}', '${TATA}');
    insert into family_members (user_id, family_id, role) values ('${ANA}', '${FAMILY}', 'student'), ('${MAMA}', '${FAMILY}', 'parent'), ('${TATA}', '${SOLO}', 'parent');
    insert into family_invites (family_id, created_by, role, token_hash) values ('${FAMILY}', '${ANA}', 'parent', 'h1'), ('${FAMILY}', '${MAMA}', 'student', 'h2');
    insert into parent_children (parent_id, child_id, child_email, status, linked_at, consent_version, consent_decided_at)
      values ('${MAMA}', '${ANA}', 'ana@x.hr', 'linked', now(), 'v2', now());
    insert into parent_children (parent_id, child_email) values ('${TATA}', ' ANA@x.hr'), ('${TATA}', 'luka@x.hr');
    ${seed(ANA)} ${seed(LUKA)}
    update profiles set parent_id = '${MAMA}' where id in ('${ANA}', '${LUKA}');
  `)
}, 60_000)
afterAll(() => db?.close())

describe('brisanje računa', () => {
  it('svaka veza na auth.users ima pravilo brisanja', async () => {
    const all = await links()
    expect(all.length).toBeGreaterThan(40)
    expect(all.filter(l => !['c', 'n'].includes(l.rule))).toEqual([])
  })

  it('veza na postojećoj bazi zadržava naziv i odredište', async () => {
    expect(await rows(`select conname::text n, confrelid::regclass::text t, confdeltype::text d from pg_constraint
      where conname in ('profiles_id_fkey', 'profiles_parent_id_fkey', 'subscriptions_user_id_fkey') order by 1`)).toEqual([
      { n: 'profiles_id_fkey', t: 'auth.users', d: 'c' }, { n: 'profiles_parent_id_fkey', t: 'profiles', d: 'n' }, { n: 'subscriptions_user_id_fkey', t: 'profiles', d: 'c' }])
  })

  it('primjer pokriva svaku povezanu tablicu, i novu', async () => {
    const empty = []
    for (const { tbl, col } of await links()) {
      const [{ n }] = await rows(`select count(*)::int n from ${tbl} where ${col} is not null`)
      if (!n) empty.push(`${tbl}.${col}`)
    }
    expect(empty, 'dodaj redak u seed()').toEqual([])
  })

  it('jedna naredba briše sve podatke te osobe, a tuđe ne dira', async () => {
    const count = async user => Object.fromEntries(await Promise.all((await links()).map(async ({ tbl, col }) =>
      [`${tbl}.${col}`, (await rows(`select count(*)::int n from ${tbl} where ${col} = $1`, [user]))[0].n])))
    const luka = await count(LUKA)

    await db.query('delete from auth.users where id = $1', [ANA])

    expect(Object.entries(await count(ANA)).filter(([, n]) => n)).toEqual([])
    expect(await count(LUKA)).toEqual(luka)
    expect((await rows('select count(*)::int n from plan_weeks'))[0].n).toBe(1)
    // Ni u kopijama redaka unutar audita.
    expect(await rows(`select id from pragovi_audit where concat(old_values, new_values) like '%${ANA}%'`)).toEqual([])
    // Podaci o pragovima ostaju, bez osobe.
    expect((await rows('select count(*)::int n from pragovi_staging'))[0].n).toBe(2)
  })

  it('obitelj ostaje drugom članu, a pozivi i veze obrisanog nestaju', async () => {
    expect(await rows('select id, created_by from family_accounts order by id')).toEqual([
      { id: FAMILY, created_by: null }, { id: SOLO, created_by: TATA }])
    expect(await rows('select token_hash from family_invites')).toEqual([{ token_hash: 'h2' }])
    expect(await rows('select child_email from parent_children')).toEqual([{ child_email: 'luka@x.hr' }])
  })

  it('u statistici ne ostaje ništa što povezuje događaje obrisane osobe', async () => {
    expect(await rows(`select event_name, session_id, url, meta from analytics_events where user_id is null and session_id <> 'ses-${LUKA}' order by 1`)).toEqual([
      { event_name: 'e', session_id: 'obrisan-racun', url: null, meta: {} },
      { event_name: 'prije-prijave', session_id: 'obrisan-racun', url: null, meta: {} }])
    expect(await rows(`select count(*)::int n from analytics_events where session_id = 'ses-${LUKA}'`)).toEqual([{ n: 2 }])
    expect(await rows('select metadata from paywall_events where user_id is null')).toEqual([{ metadata: {} }])
  })

  it('zadnji član odnosi praznu obitelj', async () => {
    await db.query('delete from auth.users where id = $1', [TATA])
    expect(await rows('select id from family_accounts')).toEqual([{ id: FAMILY }])
  })

  it('kvar usred brisanja vraća sve', async () => {
    await db.exec(`create function public.test_fail() returns trigger language plpgsql as $f$ begin raise exception 'kvar'; end $f$;
      create trigger test_fail before delete on public.sim_progress for each row execute function public.test_fail();`)
    await expect(db.query('delete from auth.users where id = $1', [LUKA])).rejects.toThrow('kvar')
    expect(await rows(`select count(*)::int n from analytics_events where user_id = '${LUKA}'`)).toEqual([{ n: 1 }])
    expect(await rows('select id from auth.users where id = $1', [LUKA])).toHaveLength(1)
  })
})

describe('prava', () => {
  it('poslužitelj čita svaku tablicu s podacima korisnika, a klijent ne zove čišćenje', async () => {
    // Podaci o pragovima nisu osobni, a kod za brisanje čitaju samo funkcije.
    const admin = ['pragovi', 'pragovi_audit', 'pragovi_staging', 'account_deletion_codes']
    const tables = [...new Set((await links()).map(l => l.tbl)), 'plan_weeks'].filter(t => !admin.includes(t))
    const denied = []
    await db.exec('set role service_role')
    try {
      for (const t of tables) await db.query(`select 1 from public.${t} limit 1`).catch(e => denied.push(`${t}: ${e.message}`))
    } finally { await db.exec('reset role') }
    expect(denied).toEqual([])
    for (const role of ['anon', 'authenticated']) {
      expect(await rows(`select has_function_privilege('${role}', 'public.clean_up_deleted_account()', 'execute') ok`)).toEqual([{ ok: false }])
    }
  })
})
