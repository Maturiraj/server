import { readFileSync, readdirSync } from 'node:fs'
import { novaBaza } from './nova-baza.mjs'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { diffFromQuery, diffThreshold, parseThreshold } from '@/supabase/functions/scrape-azvo/diff'

const dir = 'supabase/migrations/'
const ADMIN = '00000000-0000-4000-8000-000000000001'
const ANA = '00000000-0000-4000-8000-000000000002'
const RANIJE = '00000000-0000-4000-8000-000000000003'

let db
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
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql') && f <= '20261226170000_threshold_import.sql').sort()) await db.exec(readFileSync(dir + f, 'utf8'))
  await db.exec(`insert into auth.users (id) values ('${ADMIN}'), ('${ANA}'), ('${RANIJE}');
    insert into profiles (id) values ('${ADMIN}'), ('${ANA}') on conflict do nothing; update profiles set role = 'admin' where id = '${ADMIN}';`)
}, 60_000)
afterAll(() => db?.close())
beforeEach(async () => {
  await db.exec(`begin; delete from pragovi;
    insert into pragovi (studij_id, godina, prag, prijavljenih, upisanih, source, source_url, verified, last_verified_at, last_verified_by)
    values ('mef_zg__medicina', 2025, 654, 900, 300, 'AZVO', 'https://azvo.hr', true, '2026-01-01', '${RANIJE}');
    insert into pragovi (studij_id, godina, prag, verified) values ('mef_zg__medicina', 2024, 640, false), ('vef__vet', 2025, 500, true)`)
})
afterEach(() => db.exec('rollback'))

const as = async (uid, q, p, role = 'authenticated') => {
  await db.exec(`savepoint s; set local test.uid = '${uid}'; set local role ${role}`)
  try { const { rows } = await db.query(q, p); await db.exec('reset role'); return rows } catch (e) { await db.exec('rollback to s'); throw e }
}
const uvezi = async (values, godina = 2025, status = 'changed') => {
  const r = { prag: null, prijavljenih: null, upisanih: null, url: 'https://uvoz.hr', ...values }
  const { rows: [{ id }] } = await db.query(`insert into pragovi_staging (run_id, studij_id, studij_naziv, godina, prag, prijavljenih, upisanih, source, source_url, diff_status)
    values (gen_random_uuid(), 'mef_zg__medicina', 'Medicina', $1, $2, $3, $4, 'uvoz', $6, $5) returning id`, [godina, r.prag, r.prijavljenih, r.upisanih, status, r.url])
  return as(ADMIN, 'select apply_staging_batch(array[$1::bigint]) r', [id]).then(x => x[0].r)
}
const stanje = async (godina = 2025) => (await db.query(`select prag, prijavljenih p, upisanih u, source s, source_url url, verified v, last_verified_at::date::text d, last_verified_by b from pragovi where studij_id = 'mef_zg__medicina' and godina = $1`, [godina])).rows.map(r => ({ ...r, prag: r.prag === null ? null : Number(r.prag) }))[0]
const PRIJE = { prag: 654, p: 900, u: 300, s: 'AZVO', url: 'https://azvo.hr', v: true, d: '2026-01-01', b: RANIJE }

describe('uvoz pragova', () => {
  it('red bez praga ne mijenja ništa i ne broji se kao primijenjen', async () => {
    expect(await uvezi({ prijavljenih: 950 })).toMatchObject({ applied: 0, failed: 1, errors: [{ error: 'Row has no threshold' }] })
    expect(await stanje()).toEqual(PRIJE)
    expect((await db.query('select diff_status s from pragovi_staging')).rows).toEqual([{ s: 'changed' }])
    expect(await uvezi({ upisanih: 10 }, 2026, 'new')).toMatchObject({ applied: 0, failed: 1 })
    expect(await stanje(2026)).toBeUndefined()
  })
  it('novi prag mijenja vrijednost, izvor i potvrdu, a prazne brojeve ostavlja', async () => {
    await uvezi({ prag: 660 })
    const novo = { prag: 660, p: 900, u: 300, s: 'uvoz', url: 'https://uvoz.hr', v: true, d: new Date().toISOString().slice(0, 10), b: ADMIN }
    expect(await stanje()).toEqual(novo)
    await uvezi({ prag: 0, prijavljenih: 5, upisanih: 0 })
    expect(await stanje()).toEqual({ ...novo, prag: 0, p: 5, u: 0 })
    expect((await db.query('select distinct diff_status s, reviewed_by b from pragovi_staging')).rows).toEqual([{ s: 'applied', b: ADMIN }])
  })
  it('decimalni prag prolazi kroz uvoz bez zaokruživanja', async () => {
    await uvezi({ prag: 654.3 })
    expect((await stanje()).prag).toBe(654.3)
    expect((await db.query(`select new_values->'prag' p from pragovi_audit order by id desc limit 1`)).rows).toEqual([{ p: 654.3 }])
  })
  it('nepotvrđen prag postaje potvrđen, a poveznica koje u uvozu nema ostaje', async () => {
    await uvezi({ prag: 641 }, 2024)
    expect(await stanje(2024)).toMatchObject({ prag: 641, v: true, url: 'https://uvoz.hr' })
    await uvezi({ prag: 642, url: null }, 2024)
    expect(await stanje(2024)).toMatchObject({ prag: 642, url: 'https://uvoz.hr' })
  })
  it('red koji nije za primjenu odbija se', async () => {
    for (const status of ['unchanged', 'applied', 'rejected']) expect(await uvezi({ prag: 1 }, 2025, status)).toMatchObject({ applied: 0, failed: 1 })
    expect(await stanje()).toEqual(PRIJE)
  })
  it('prag briše samo administrator izričitom radnjom, uz trag', async () => {
    const obrisi = (uid, role) => as(uid, `select clear_prag('mef_zg__medicina', 2025) r`, [], role)
    await expect(obrisi(ANA)).rejects.toThrow('Unauthorized')
    await expect(obrisi(ADMIN, 'anon')).rejects.toThrow(/permission denied/)
    expect(await stanje()).toEqual(PRIJE)
    expect(await obrisi(ADMIN)).toEqual([{ r: true }])
    expect((await db.query('select studij_id s, godina g, prag from pragovi where prag is not null order by g')).rows).toEqual([{ s: 'mef_zg__medicina', g: 2024, prag: '640' }, { s: 'vef__vet', g: 2025, prag: '500' }])
    expect(await stanje()).toMatchObject({ prag: null, p: 900, u: 300, s: null, url: null, v: false, b: ADMIN })
    expect((await db.query(`select old_values->>'prag' o, new_values->>'prag' n, changed_by c from pragovi_audit order by id desc limit 1`)).rows).toEqual([{ o: '654', n: null, c: ADMIN }])
    expect(await obrisi(ADMIN)).toEqual([{ r: false }])
  })
  it('uvoz i dalje traži administratora', async () => {
    await expect(as(ANA, 'select apply_staging_row(1)')).rejects.toThrow('Unauthorized')
  })
})

describe('usporedba pri uvozu', () => {
  const postojeci = { prag: 654, prijavljenih: 900, upisanih: null }
  it('praznina nije promjena', () => {
    for (const red of [{ prag: null, prijavljenih: 950 }, { upisanih: 1 }]) for (const p of [postojeci, null]) expect(diffThreshold(p, red)).toEqual({ status: 'unchanged' })
    expect(diffThreshold(postojeci, { prag: 654, upisanih: null })).toEqual({ status: 'unchanged' })
  })
  it('neuspjelo čitanje prekida uvoz umjesto da red proglasi novim', () => {
    expect(() => diffFromQuery({ data: null, error: { message: 'x' } }, { prag: 1 })).toThrow('pragovi: x')
    expect(diffFromQuery({ data: postojeci, error: null }, { prag: 654 })).toEqual({ status: 'unchanged' })
  })
  it('stvarna promjena sadrži samo promijenjene vrijednosti', () => {
    expect(diffThreshold(postojeci, { prag: 660, prijavljenih: null, upisanih: 300 })).toEqual({
      status: 'changed', delta: { prag: { old: 654, new: 660 }, upisanih: { old: null, new: 300 } } })
    expect(diffThreshold(null, { prag: 0 })).toEqual({ status: 'new' })
  })
  it.each([
    [654.3, 654.3], ['654,3', 654.3], ['654.3', 654.3], [' 654,3 bodova ', 654.3], ['714', 714], ['1.000,5', 1000.5], ['1000', 1000], [0, 0],
    ['', null], ['-', null], ['–', null], [null, null], [undefined, null],
  ])('prag iz izvora %j čita kao %j', (value, expected) => { expect(parseThreshold(value)).toBe(expected) })
  it.each(['1.000', '654,25', 654.25, '654.123', '654,3 / 700', 'nema', NaN, -5, true, '6543,', '12345'])('prag %j ne pogađa ni ne zaokružuje, nego prekida uvoz', value => {
    expect(() => parseThreshold(value)).toThrow(/Neispravan prag u izvoru/)
  })
})
