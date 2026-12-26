import { readFileSync, readdirSync } from 'node:fs'
import { novaBaza } from './nova-baza.mjs'
import { afterAll, beforeAll, expect, it } from 'vitest'

const dir = 'supabase/migrations/'
const M = '20261226200000_profiles_write_access.sql'
const ANA = '00000000-0000-4000-8000-000000000001'
const LUKA = '00000000-0000-4000-8000-000000000002'
let db
const rows = async (q, p) => (await db.query(q, p)).rows
const kao = async (role, uid, q, p) => {
  await db.exec(`set test.uid = '${uid}'; set role ${role}`)
  try { return await rows(q, p) } finally { await db.exec('reset role') }
}

beforeAll(async () => {
  db = await novaBaza()
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;
    create function auth.role() returns text language sql stable as $f$ select current_user::text $f$;
    create function auth.jwt() returns jsonb language sql stable as $f$ select '{}'::jsonb $f$;`)
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql') && f < M).sort()) await db.exec(readFileSync(dir + f, 'utf8'))
  // Postojeća baza može imati i šire politike i prava po stupcima.
  await db.exec(`create policy vlastiti on profiles for all to authenticated using (auth.uid() = id) with check (auth.uid() = id);
    grant insert (id, full_name) on profiles to authenticated;`)
  await db.exec(readFileSync(dir + M, 'utf8')) // bez objekata kojih u repozitoriju nema
  await db.exec(`create table user_subscriptions (id int); create table content_import_jobs (id int);
    create view active_subscriptions as select 1 as id;
    do $x$ begin -- dio funkcija mogu već stvoriti starije migracije
      if to_regproc('public.create_user_notification') is null then create function create_user_notification(uuid, text) returns int language sql as 'select 1'; end if;
      if to_regproc('public.anonymize_user_analytics') is null then create function anonymize_user_analytics(uuid) returns int language sql as 'select 1'; end if;
      if to_regproc('public.check_and_increment_ai_usage') is null then create function check_and_increment_ai_usage(uuid, int) returns int language sql as 'select 1'; end if;
      if to_regproc('public.start_pro_trial') is null then create function start_pro_trial() returns int language sql as 'select 1'; end if;
    end $x$;
    create function druga(uuid) returns int language sql as 'select 1';`)
  await db.exec(readFileSync(dir + M, 'utf8'))
  await db.exec(readFileSync(dir + M, 'utf8'))
}, 60_000)
afterAll(() => db?.close())

it('registracija i dalje stvara profil, a brisanje računa ga briše', async () => {
  await db.exec('create role auth_admin; grant usage on schema auth to auth_admin; grant all on auth.users to auth_admin; set role auth_admin')
  await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'ana@test.hr', '{"full_name":"Ana"}'), ($2, 'luka@test.hr', '{}')`, [ANA, LUKA])
  await db.exec('reset role')
  expect(await rows('select full_name, role from profiles where id = $1', [ANA])).toEqual([{ full_name: 'Ana', role: 'user' }])
  await db.exec('set role auth_admin')
  await db.query('delete from auth.users where id = $1', [LUKA])
  await db.exec('reset role')
  expect(await rows('select id from profiles')).toEqual([{ id: ANA }])
})
it('korisnik čita i mijenja dopuštena polja, ali redak ne stvara i ne briše', async () => {
  expect(await kao('authenticated', ANA, `update profiles set full_name = 'Ana K.' returning full_name`)).toEqual([{ full_name: 'Ana K.' }])
  for (const [role, uid] of [['authenticated', ANA], ['authenticated', LUKA], ['anon', '']]) {
    for (const q of [`insert into profiles (id) values ('${uid || LUKA}')`, `insert into profiles (id, full_name) values ('${uid || LUKA}', 'x') on conflict (id) do update set full_name = 'x'`, 'delete from profiles', 'truncate profiles cascade']) {
      await expect(kao(role, uid, q), `${role}: ${q}`).rejects.toThrow(/permission denied/)
    }
  }
  expect(await rows('select full_name from profiles')).toEqual([{ full_name: 'Ana K.' }])
})
it('poslužitelj zadržava prava', async () => {
  expect(await kao('service_role', '', `update profiles set plan_type = 'pro' returning plan_type`)).toEqual([{ plan_type: 'pro' }])
  expect(await kao('service_role', '', 'delete from profiles returning id')).toEqual([{ id: ANA }])
})
it('interne tablice, poglede i funkcije koristi samo poslužitelj', async () => {
  const objekti = ['user_subscriptions', 'content_import_jobs', 'active_subscriptions', 'conversion_rates', 'event_stats_daily', 'funnel_prijemni']
  expect(await rows(`select t, r from unnest($1::text[]) t, unnest(array['anon', 'authenticated']) r
    where has_table_privilege(r, t, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')`, [objekti])).toEqual([])
  expect(await rows(`select t from unnest($1::text[]) t where not has_table_privilege('service_role', t, 'SELECT')`, [objekti])).toEqual([])
  expect(await rows(`select relname::text t from pg_class where relname in ('user_subscriptions', 'content_import_jobs') and not relrowsecurity`)).toEqual([])
  const smije = await rows(`select p.proname::text f, string_agg(r, ',' order by r) r from pg_proc p, unnest(array['anon', 'authenticated', 'service_role']) r
    where p.proname in ('create_user_notification', 'anonymize_user_analytics', 'check_and_increment_ai_usage', 'druga') and has_function_privilege(r, p.oid, 'EXECUTE') group by 1 order by 1`)
  expect(smije).toEqual([{ f: 'anonymize_user_analytics', r: 'service_role' }, { f: 'check_and_increment_ai_usage', r: 'service_role' },
    { f: 'create_user_notification', r: 'service_role' }, { f: 'druga', r: 'anon,authenticated,service_role' }])
  await expect(kao('authenticated', ANA, 'select start_pro_trial()')).rejects.toThrow(/permission denied/)
})
