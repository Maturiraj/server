import { readdirSync, readFileSync } from 'node:fs'
import { novaBaza } from './nova-baza.mjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ admin: vi.fn() }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: mocks.admin }))
import { GET } from '@/app/api/cron/medicinar/archive-expired-targets/route'

const sql = file => readFileSync('supabase/migrations/' + file, 'utf8')
// Evidencija se traži po sadržaju, jer se ime njezine migracije može promijeniti.
// Počinje migracijom koja stvara ai_usage_monthly; starije ne pripadaju ovoj evidenciji.
const stvara = ime => new RegExp(String.raw`create\s+(or\s+replace\s+)?(table|function)\s+(if\s+not\s+exists\s+)?("?public"?\.)?"?${ime}`, 'i')
const ranije = readdirSync('supabase/migrations').filter(f => f.endsWith('.sql') && f < '20261226155000').sort().map(sql)
const evidencija = ranije.slice(ranije.findIndex(text => stvara('ai_usage_monthly\\b').test(text))).filter(text => stvara('ai_usage_').test(text))
const DOPUNA = ['ai_usage_mark_uncertain(uuid)', 'ai_usage_prune()', 'ai_usage_release(uuid)', 'ai_usage_stats(uuid,date)']
const ANA = '00000000-0000-4000-8000-000000000001'
const LUKA = '00000000-0000-4000-8000-000000000002'
const req = n => `10000000-0000-4000-8000-00000000000${n}`

describe('istekle rezervacije', () => {
  let db, pocetne, bezDopune, dopunjene
  const funkcije = async () => (await db.query(`select oid::regprocedure::text f, prosrc, prosecdef, proconfig, provolatile,
    has_function_privilege('anon', oid, 'EXECUTE') a, has_function_privilege('authenticated', oid, 'EXECUTE') u, has_function_privilege('service_role', oid, 'EXECUTE') s
    from pg_proc where proname like 'ai_usage_%' order by 1`)).rows
  const one = async (q, p) => Object.values((await db.query(q, p)).rows[0])[0]
  const reserve = (n, amount, user = ANA, period = '2026-12-01', budget = 100, limit = null) =>
    one(`select public.ai_usage_reserve($1, $2, 'ai-profesor', 'm', $3, $4, $5, now() + interval '10 minutes', $6)`, [user, req(n), period, budget, amount, limit])
  const complete = (n, amount) => one(`select public.ai_usage_complete($1, 1, 1, 0, 0, $2, 'v1')`, [req(n), amount])
  const age = (n, interval) => db.query(`update ai_usage_reservations set expires_at = now() - $2::interval where request_id = $1`, [req(n), interval])
  const expire = () => one('select public.ai_usage_expire()')
  const month = async (user = ANA, period = '2026-12-01') => (await db.query('select spent_microusd::int s, reserved_microusd::int r from ai_usage_monthly where user_id = $1 and period = $2', [user, period])).rows[0]
  const states = async () => Object.fromEntries((await db.query('select right(request_id::text, 1) n, state from ai_usage_reservations order by 1')).rows.map(r => [r.n, r.state]))

  beforeEach(async () => {
    db = await novaBaza()
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
      create schema auth; create table auth.users (id uuid primary key); insert into auth.users values ('${ANA}'), ('${LUKA}');`)
    for (const text of evidencija) await db.exec(text)
    // Postojeća baza ima samo tablice te reserve i complete.
    pocetne = await funkcije()
    await db.exec(DOPUNA.map(f => `drop function if exists public.${f};`).join('') + `
      alter table ai_usage_reservations rename constraint ai_usage_reservations_state_check to stanje`)
    bezDopune = await funkcije()
    await db.exec(sql('20261226155000_ai_usage_functions.sql'))
    dopunjene = await funkcije()
    await db.exec(sql('20261226155000_ai_usage_functions.sql'))
    await db.exec(sql('20261226160000_ai_usage_expire.sql'))
  })
  afterEach(() => db.close())

  it('dopuna dodaje samo funkcije koje nedostaju, a postojeće ne mijenja', () => {
    expect(bezDopune.map(f => f.f.split('(')[0])).toEqual(['ai_usage_complete', 'ai_usage_reserve'])
    expect(dopunjene.filter(f => !DOPUNA.includes(f.f))).toEqual(bezDopune)
    const dodane = dopunjene.filter(f => DOPUNA.includes(f.f))
    expect(dodane.map(f => f.f)).toEqual(DOPUNA)
    for (const f of dodane) expect(f).toMatchObject({ prosecdef: true, proconfig: ['search_path=""'], a: false, u: false, s: true })
    // Ako ih je evidencija već imala, sadržaj ostaje isti.
    for (const f of pocetne) expect(dopunjene).toContainEqual(f)
  })
  it('vraća samo neiskorišten iznos, a potvrđenu potrošnju ne dira', async () => {
    await reserve(1, 30); await complete(1, 25)
    await reserve(2, 40)
    await reserve(3, 20); await db.query('select public.ai_usage_mark_uncertain($1)', [req(3)])
    await reserve(4, 5)
    for (const n of [1, 2, 3]) await age(n, '2 hours')
    expect(await month()).toEqual({ s: 25, r: 65 })
    expect(await reserve(5, 40)).toBe(false)
    expect(await expire()).toBe(1)
    expect(await month()).toEqual({ s: 25, r: 25 })
    expect(await states()).toEqual({ 1: 'completed', 2: 'expired', 3: 'uncertain', 4: 'reserved' })
    expect((await db.query('select request_id, actual_microusd::int a from ai_usage_events')).rows).toEqual([{ request_id: req(1), a: 25 }])
    expect(await reserve(5, 40)).toBe(true)
    expect(await expire()).toBe(0)
    expect(await month()).toEqual({ s: 25, r: 65 })
  })
  it('čeka sat vremena nakon isteka, pa ishod koji kasni ostaje zabilježen', async () => {
    await reserve(1, 30); await age(1, '59 minutes')
    expect(await expire()).toBe(0)
    expect(await complete(1, 28)).toBe(true)
    await age(1, '1 day')
    expect(await expire()).toBe(0)
    expect(await month()).toEqual({ s: 28, r: 0 })
  })
  it('zbraja zasebno po korisniku i mjesecu', async () => {
    await reserve(1, 10); await reserve(2, 15); await reserve(3, 20, LUKA); await reserve(4, 26, ANA, '2026-11-01'); await reserve(5, 7, LUKA)
    for (const n of [1, 2, 3, 4]) await age(n, '2 hours')
    expect(await expire()).toBe(4)
    expect([await month(), await month(ANA, '2026-11-01'), await month(LUKA)]).toEqual([{ s: 0, r: 0 }, { s: 0, r: 0 }, { s: 0, r: 7 }])
  })
  it('istekla poruka i dalje se broji u mjesečni broj poruka', async () => {
    await reserve(1, 1, ANA, '2026-12-01', 100, 1); await age(1, '2 hours'); await expire()
    expect(await reserve(2, 1, ANA, '2026-12-01', 100, 1)).toBe(false)
  })
  it('stari istekli zapis briše se kao i ostali završeni, a otvoreni ostaje', async () => {
    await reserve(1, 1); await reserve(2, 1); await age(1, '2 hours'); await expire()
    await db.exec(`update ai_usage_reservations set created_at = now() - interval '91 days'`)
    await db.query('select public.ai_usage_prune()')
    expect(await states()).toEqual({ 2: 'reserved' })
  })
  it('pokreće je samo poslužitelj', async () => {
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`reset role; set role ${role}`)
      await expect(expire()).rejects.toThrow(/permission denied/)
    }
    await db.exec('reset role; set role service_role')
    expect(await expire()).toBe(0)
  })
})

it('dnevni posao poziva čišćenje, a njegov kvar ne zaustavlja arhiviranje', async () => {
  vi.stubEnv('CRON_SECRET', 's')
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const rpc = vi.fn().mockResolvedValue({ error: { code: 'PGRST202' } })
  const query = { select: () => query, eq: () => query, not: () => query, lt: async () => ({ data: [], error: null }) }
  mocks.admin.mockReturnValue({ rpc, from: () => query })
  const run = authorization => GET(new Request('https://test.hr/x', { headers: { authorization } }))
  expect((await run('Bearer krivo')).status).toBe(401)
  expect(rpc).not.toHaveBeenCalled()
  expect((await run('Bearer s')).status).toBe(200)
  expect(rpc).toHaveBeenCalledWith('ai_usage_expire')
  expect(log).toHaveBeenCalled()
  vi.unstubAllEnvs(); log.mockRestore()
})
