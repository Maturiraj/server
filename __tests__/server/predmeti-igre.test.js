import { readFileSync } from 'node:fs'
import { novaBaza } from './nova-baza.mjs'
import { afterEach, beforeEach, expect, it } from 'vitest'

const sql = file => readFileSync('supabase/migrations/' + file, 'utf8')
const ANA = '00000000-0000-4000-8000-000000000001'
const SUBJECTS = ['hrv', 'mat', 'eng', 'pov', 'geo', 'bio', 'kem', 'fiz', 'soc', 'psi', 'pig', 'fil', 'inf', 'eti', 'vje', 'gla']

let db
beforeEach(async () => {
  db = await novaBaza()
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key); insert into auth.users values ('${ANA}');
    create function auth.uid() returns uuid language sql stable as $f$ select null::uuid $f$;
    create table ab_experiments (id text primary key, name text, description text, variants text[], weights int[], status text);`)
  await db.exec(sql('20260721000000_game_mode_hrv.sql'))
})
afterEach(() => db.close())

const insert = {
  game_sessions: s => db.query(`insert into game_sessions (id, user_id, subject_id, recipe, seed, manifest, content_version, runtime_version)
    values (gen_random_uuid(), $1, $2, 'quick_review', 1, '{}', '1', '1')`, [ANA, s]),
  learning_attempt_events: s => db.query(`insert into learning_attempt_events (user_id, subject_id, question_id, concept_id, mode, correct, evidence_weight, sequence)
    values ($1, $2, 'q', 'c', 'runner', true, 1, 1)`, [ANA, s]),
  user_concept_mastery: s => db.query(`insert into user_concept_mastery (user_id, subject_id, concept_id) values ($1, $2, $2 || '.ispiti')`, [ANA, s]),
}

it.each(Object.keys(insert))('%s prima sve predmete igre i ništa drugo', async table => {
  await expect(insert[table]('pov')).rejects.toThrow(/check/)
  await insert[table]('hrv')
  await db.exec(sql('20261226140000_game_subjects.sql'))
  await db.exec(sql('20261226140000_game_subjects.sql'))
  for (const s of SUBJECTS.slice(1)) await insert[table](s)
  for (const s of ['log', '', 'HRV']) await expect(insert[table](s), s).rejects.toThrow(/subject_id_check/)
  expect((await db.query(`select subject_id s from ${table}`)).rows.map(r => r.s).sort()).toEqual([...SUBJECTS].sort())
})
it('ostala ograničenja ostaju, a zatečeno drukčijeg naziva se zamjenjuje', async () => {
  const checks = async () => (await db.query(`select conrelid::regclass || ' ' || conname c from pg_constraint where contype = 'c' and connamespace = 'public'::regnamespace order by 1`)).rows.map(r => r.c)
  const before = await checks()
  await db.exec(`alter table game_sessions drop constraint game_sessions_subject_id_check; alter table game_sessions add constraint predmet check (subject_id in ('hrv', 'pov'))`)
  await db.exec(sql('20261226140000_game_subjects.sql'))
  expect(await checks()).toEqual(before)
})
