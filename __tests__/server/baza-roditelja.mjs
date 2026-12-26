import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { novaBaza } from './nova-baza.mjs'

const dir = resolve(process.cwd(), 'supabase/migrations')
const id = n => `00000000-0000-4000-8000-00000000000${n}`
export const [DIJETE, RODITELJ, STRANAC, NA_CEKANJU, BEZ_PLANA] = [1, 2, 3, 4, 5].map(id)

/**
 * Baza sa svim migracijama do uključivo `last` i zadanim pravima kakva daje Supabase.
 * plan_weeks i study_plans u migracijama nemaju sve stupce ni politike vlasnika, pa ih
 * dodaje priprema, onako kako ih koristi aplikacija.
 */
export async function baza(last) {
  const db = await novaBaza()
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz,
      raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;
    create function auth.role() returns text language sql stable as $f$ select current_user::text $f$;
    create function auth.jwt() returns jsonb language sql stable as $f$ select '{}'::jsonb $f$;`)
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql') && f <= last).sort()) {
    try { await db.exec(readFileSync(resolve(dir, file), 'utf8')) } catch (e) { throw new Error(`${file}: ${e.message}`) }
  }
  await db.exec(`
    alter table study_plans add column if not exists is_active boolean default true, add column if not exists title text;
    alter table plan_weeks add column if not exists completed boolean default false, add column if not exists note text;
    create policy test_own on study_plans for all using (auth.uid() = user_id);
    create policy test_own on plan_weeks for all using (exists (select 1 from study_plans p where p.id = plan_id and p.user_id = auth.uid()));
    insert into auth.users (id, email) values ${[1, 2, 3, 4, 5].map(n => `('${id(n)}', 'k${n}@test.hr')`).join(', ')};
    insert into parent_children (parent_id, child_id, child_email, status, linked_at, consent_version, consent_decided_at) values
      ('${RODITELJ}', '${DIJETE}', 'k1@test.hr', 'linked', now(), 'v2', now()),
      ('${RODITELJ}', '${BEZ_PLANA}', 'k5@test.hr', 'linked', now(), 'v2', now());
    insert into parent_children (parent_id, child_email, status) values ('${NA_CEKANJU}', 'k1@test.hr', 'pending');
    insert into study_plans (id, user_id, is_active, title, created_at) values
      ('${id(8)}', '${DIJETE}', false, 'stari', now()), ('${id(9)}', '${DIJETE}', true, 'privatno', now() - interval '1 day');
    insert into plan_weeks (plan_id, completed, note) values
      ('${id(8)}', true, 'x'), ('${id(9)}', true, 'privatno'), ('${id(9)}', false, 'privatno'), ('${id(9)}', false, null);
    insert into checklist_progress (user_id, item_id) values ('${DIJETE}', 'a');
    insert into activity_events (user_id, section, duration_s) values ('${DIJETE}', 'skripte', 60);
    insert into user_target_studiji (user_id, studij_id) values ('${DIJETE}', 'mef_zg__medicina');
    insert into user_predmet_progress (user_id, predmet) values ('${DIJETE}', 'fizika');
    insert into simulator_attempts (user_id, predmeti, question_count, time_limit_s, question_ids) values ('${DIJETE}', '{fizika}', 1, 60, '{q1}');`)
  return db
}

export async function kao(db, uid, query, params, role = 'authenticated') {
  await db.exec(`set test.uid = '${uid ?? ''}'; set role ${role}`)
  try { return (await db.query(query, params)).rows } finally { await db.exec('reset role') }
}
