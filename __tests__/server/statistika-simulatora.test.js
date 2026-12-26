import { readFileSync, readdirSync } from 'node:fs'
import { novaBaza } from './nova-baza.mjs'
import { afterEach, beforeEach, expect, it } from 'vitest'

const dir = 'supabase/migrations/'
const sql = f => readFileSync(dir + f, 'utf8')
const id = n => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
async function baza(last) {
  const db = await novaBaza()
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;
    create function auth.role() returns text language sql stable as $f$ select nullif(current_setting('test.role', true), '') $f$;
    create function auth.jwt() returns jsonb language sql stable as $f$ select jsonb_build_object('email', (select email from auth.users where id = auth.uid())) $f$;
    grant select on auth.users to authenticated;`)
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql') && f <= last).sort()) await db.exec(sql(f))
  return db
}
const kao = async (db, role, uid, q, p) => {
  await db.exec(`set test.uid = '${uid ?? ''}'; set test.role = '${role}'; set role ${role}`)
  try { return (await db.query(q, p)).rows } finally { await db.exec(`reset role; set test.uid = ''; set test.role = ''`) }
}

const M = '20261226180000_attempt_stats.sql'
const T = 'mef_zg__medicina'
let db
const pokusaj = (n, score, status = 'completed') => db.query(`insert into simulator_attempts (user_id, target_studij_id, predmeti, question_count, time_limit_s, question_ids, status, score_pct)
  values ($1, $2, '{fizika}', 1, 60, '{q}', $3, $4) returning id`, [id(n), T, status, score]).then(r => r.rows[0].id)
const percentil = (role, uid, attempt) => kao(db, role, uid, 'select public.compute_attempt_percentile($1)::float p', [attempt]).then(r => r[0].p)
const statistika = (role, uid) => kao(db, role, uid, 'select * from simulator_stats where target_studij_id = $1', [T])
beforeEach(async () => {
  db = await baza(M)
  await db.exec(`insert into auth.users (id) values ${Array.from({ length: 12 }, (_, n) => `('${id(n + 1)}')`).join(',')}`)
}, 60_000)
afterEach(() => db.close())

it('učenik računa samo vlastiti percentil, a poslužitelj svačiji', async () => {
  const mine = await pokusaj(1, 77)
  for (let n = 2; n <= 10; n++) await pokusaj(n, n * 10 - 15)
  expect(await percentil('authenticated', id(1), mine)).toBe(80)
  // Lošiji raniji pokušaji drugog učenika ne mijenjaju ništa: vrijedi njegov najbolji (85).
  await pokusaj(10, 1); await pokusaj(10, 2)
  expect(await percentil('authenticated', id(1), mine)).toBe(80)
  const other = await pokusaj(11, 50)
  expect(await percentil('authenticated', id(1), other)).toBeNull()
  expect((await db.query('select percentile from simulator_attempts where id = $1', [other])).rows).toEqual([{ percentile: null }])
  expect(await percentil('service_role', null, other)).toBeGreaterThan(0)
  await expect(percentil('anon', null, mine)).rejects.toThrow(/permission denied/)
})
it('dovršetak koji upiše poslužitelj sam računa percentil', async () => {
  for (let n = 2; n <= 10; n++) await pokusaj(n, 10)
  const mine = await pokusaj(1, null, 'in_progress')
  await kao(db, 'service_role', null, `update simulator_attempts set status = 'completed', score_pct = 60 where id = $1`, [mine])
  expect(await kao(db, 'authenticated', id(1), 'select percentile::float p from simulator_attempts')).toEqual([{ p: 90 }])
})
it('učenik svoje pokušaje čita, ali ih ne može upisati ni promijeniti', async () => {
  await db.exec('grant update (score_pct) on simulator_attempts to authenticated')
  await db.exec(sql(M))
  const mine = await pokusaj(1, 77)
  await pokusaj(2, 50)
  expect(await kao(db, 'authenticated', id(1), 'select id from simulator_attempts')).toEqual([{ id: mine }])
  for (const q of ['update simulator_attempts set score_pct = 50', 'delete from simulator_attempts', 'truncate simulator_attempts',
    `insert into simulator_attempts (user_id, target_studij_id, predmeti, question_count, time_limit_s, question_ids, status, score_pct) values ('${id(1)}', '${T}', '{f}', 1, 1, '{q}', 'completed', 50)`]) {
    await expect(kao(db, 'authenticated', id(1), q), q).rejects.toThrow(/permission denied/)
  }
})
it('ispod deset različitih učenika nema ni statistike ni percentila', async () => {
  const mine = await pokusaj(1, 77)
  for (let n = 2; n <= 9; n++) { await pokusaj(n, 50); await pokusaj(n, 60) }
  await pokusaj(10, null)
  await pokusaj(11, 40, 'in_progress')
  // Drugi studij ne ulazi u skupinu.
  await db.query(`insert into simulator_attempts (user_id, target_studij_id, predmeti, question_count, time_limit_s, question_ids, status, score_pct) values ($1, 'vef__vet', '{f}', 1, 1, '{q}', 'completed', 5)`, [id(12)])
  expect(await statistika('authenticated', id(1))).toEqual([])
  expect(await percentil('authenticated', id(1), mine)).toBeNull()
  await pokusaj(12, 20.4)
  const [s] = await statistika('authenticated', id(1))
  // Najbolji po učeniku: 77, osam puta 60 i 20,4.
  expect(s).toEqual({ target_studij_id: T, total_attempts: 18, unique_users: 10, avg_score: '58', median_score: 60, p90_score: 62, p75_score: 60, p25_score: 60, max_score: null })
  expect(await percentil('authenticated', id(1), mine)).toBe(90)
  await expect(statistika('anon', null)).rejects.toThrow(/permission denied/)
})
it('raniji percentil iz premale skupine se poništava, a iz dovoljne ostaje', async () => {
  const mine = await pokusaj(1, 77)
  const again = () => db.exec(sql(M))
  const set = () => db.query('update simulator_attempts set percentile = 5 where id = $1', [mine])
  const get = () => db.query('select percentile::float p from simulator_attempts where id = $1', [mine]).then(r => r.rows[0].p)
  await set(); await again()
  expect(await get()).toBeNull()
  for (let n = 2; n <= 10; n++) await pokusaj(n, 10)
  await set(); await again()
  expect(await get()).toBe(5)
})
