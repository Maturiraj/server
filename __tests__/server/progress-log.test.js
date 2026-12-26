import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { novaBaza } from './nova-baza.mjs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const sql = name => readFileSync(resolve(process.cwd(), 'supabase/migrations', name), 'utf8')
const MIGRATION = '20261226020000_checklist_bonus_progress_log.sql'
const ANA = '00000000-0000-4000-8000-000000000001'
const LUKA = '00000000-0000-4000-8000-000000000002'

let db
const as = async (uid, query, params) => {
  await db.exec(`set test.uid = '${uid ?? ''}'; set role ${uid ? 'authenticated' : 'anon'}`)
  try { return (await db.query(query, params)).rows } finally { await db.exec('reset role') }
}
beforeEach(async () => {
  db = await novaBaza()
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; grant usage on schema auth to anon, authenticated;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;
    insert into auth.users values ('${ANA}'), ('${LUKA}');
  `)
  await db.exec(sql('20260401000000_profiles_bootstrap.sql'))
  await db.exec(sql('20260405000000_checklist.sql'))
})
afterEach(() => db.close())

describe('progress_log', () => {
  beforeEach(async () => { await db.exec(sql(MIGRATION)); await db.exec(sql(MIGRATION)) })

  it('prima upise iz dnevnika i iz označavanja tjedna', async () => {
    await db.exec(`with p as (insert into study_plans (user_id) values ('${ANA}') returning id) insert into plan_weeks (plan_id) select id from p`)
    const [{ plan_id, id: week_id }] = (await db.query('select plan_id, id from plan_weeks')).rows
    await as(ANA, `insert into progress_log (user_id, plan_id, subject_id, logged_date, hours_spent, mood, notes) values ($1, $2, 'mat', '2027-01-13', 1.5, 4, null)`, [ANA, plan_id])
    const [log] = await as(ANA, `insert into progress_log (user_id, plan_id, week_id, subject_id, logged_date, hours_spent) values ($1, $2, $3, 'mat', '2027-01-14', 6) returning *`, [ANA, plan_id, week_id])
    expect(log).toMatchObject({ week_id, hours_spent: '6' })
    // Poništavanje oznake tjedna briše samo njegov upis.
    await as(ANA, 'delete from progress_log where user_id = $1 and week_id = $2', [ANA, week_id])
    expect(await as(ANA, 'select subject_id from progress_log')).toHaveLength(1)
    // Reset plana prvo briše tjedne, pa dnevnik.
    await db.exec('delete from plan_weeks')
    await as(ANA, 'delete from progress_log where plan_id = $1', [plan_id])
    expect(await as(ANA, 'select 1 from progress_log')).toEqual([])
  })
  it('svatko vidi, upisuje i briše samo svoje, a anonimni ništa', async () => {
    await as(ANA, 'insert into progress_log (user_id, hours_spent) values ($1, 1)', [ANA])
    expect(await as(LUKA, 'select 1 from progress_log')).toEqual([])
    expect(await as(LUKA, 'delete from progress_log returning id')).toEqual([])
    await expect(as(LUKA, 'insert into progress_log (user_id, hours_spent) values ($1, 1)', [ANA])).rejects.toThrow(/row-level security/)
    await expect(as(null, 'select 1 from progress_log')).rejects.toThrow(/permission denied/)
    expect((await db.query('select 1 from progress_log')).rows).toHaveLength(1)
  })
})

it.each([
  ['bez stranih ključeva', 'user_id uuid', 'plan_id uuid'],
  ['s ključem bez pravila', 'user_id uuid references auth.users(id)', 'plan_id uuid references public.study_plans(id)'],
])('zatečena tablica %s zadržava podatke, a dobiva kolone, zaštitu i brisanje', async (_, user, plan) => {
  await db.exec(`create table public.progress_log (id uuid primary key default gen_random_uuid(), ${user}, ${plan}, subject_id text, logged_date date, hours_spent numeric);
    alter table public.progress_log enable row level security;
    create policy "stara" on public.progress_log using (true);
    insert into progress_log (user_id, hours_spent) values ('${ANA}', 2)`)
  if (!user.includes('references')) await db.exec('insert into progress_log (user_id, hours_spent) values (gen_random_uuid(), 9)')
  await db.exec(sql(MIGRATION))
  expect(await as(ANA, 'select hours_spent, week_id, mood from progress_log')).toEqual([{ hours_spent: '2', week_id: null, mood: null }])
  expect(await as(LUKA, 'select 1 from progress_log')).toEqual([])
  await db.query('delete from auth.users where id = $1', [ANA])
  expect((await db.query('select 1 from progress_log')).rows).toEqual([])
})

it('checklist_config čuva bodove i postignuća, uz zadane vrijednosti za postojeće retke', async () => {
  await db.exec(`insert into checklist_config (user_id) values ('${ANA}')`)
  await db.exec(sql(MIGRATION))
  const read = async uid => as(uid, 'select bonus_xp, bonuses, achievements from checklist_config')
  expect(await read(ANA)).toEqual([{ bonus_xp: 0, bonuses: { cats: {}, streakAwarded: 0, pct100: false }, achievements: [] }])
  await as(ANA, `insert into checklist_config (user_id, bonus_xp, bonuses, achievements) values ($1, 150, '{"cats":{"mat":true},"streakAwarded":7,"pct100":false}', '[{"title":"x"}]')
    on conflict (user_id) do update set bonus_xp = excluded.bonus_xp, bonuses = excluded.bonuses, achievements = excluded.achievements`, [ANA])
  expect((await read(ANA))[0]).toMatchObject({ bonus_xp: 150, bonuses: { streakAwarded: 7 } })
  expect(await read(LUKA)).toEqual([])
  await expect(as(ANA, `update checklist_config set achievements = '{}'`)).rejects.toThrow(/check/)
})
