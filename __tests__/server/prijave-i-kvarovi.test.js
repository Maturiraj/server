import { readFileSync } from 'node:fs'
import { novaBaza } from './nova-baza.mjs'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), limit: vi.fn(), getUser: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser } }) }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimitByKey: mocks.limit }))

import { POST as prijavi } from '@/app/api/quick-message/zadatak/route'
import { POST as kvar } from '@/app/api/quick-message/kvar/route'
import { cleanReport, describeError, routeTemplate, serverRoute } from '@/lib/analytics/errorReport'
import { recordServerError } from '@/lib/analytics/recordError'

const sql = file => readFileSync('supabase/migrations/' + file, 'utf8')
const ADMIN = '00000000-0000-4000-8000-000000000001'
const ANA = '00000000-0000-4000-8000-000000000002'

const post = (body, headers = {}) => new Request('https://maturiraj.hr/api', {
  method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1', ...headers },
})
const rpcResult = result => Object.assign(Promise.resolve(result), { abortSignal: () => Promise.resolve(result) })

beforeEach(() => {
  mocks.rpc.mockReset().mockImplementation(() => rpcResult({ data: 'ok', error: null }))
  mocks.limit.mockReset().mockResolvedValue({ limited: false })
  mocks.getUser.mockReset().mockResolvedValue({ data: { user: null } })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('POST /api/quick-message/zadatak', () => {
  const good = { predmet: 'mat', izvor: 'ispit', zadatak: '2025_ljeto_A:12', vrsta: 'netocno', poruka: 'Rješenje je 3.' }

  it('sprema prijavu bez prijave u račun', async () => {
    const res = await prijavi(post(good))
    expect(res.status).toBe(201)
    expect(mocks.rpc).toHaveBeenCalledWith('submit_question_report', {
      p_subject: 'mat', p_source: 'ispit', p_question: '2025_ljeto_A:12', p_reason: 'incorrect', p_details: 'Rješenje je 3.',
    })
    expect(mocks.limit.mock.calls[0][0]).toBe('ip:203.0.113.7')
  })
  it('račun je samo ključ ograničenja, ne dio prijave', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: ANA } } })
    expect((await prijavi(post(good))).status).toBe(201)
    expect(mocks.limit.mock.calls[0][0]).toBe(`racun:${ANA}`)
    expect(JSON.stringify(mocks.rpc.mock.calls)).not.toContain(ANA)
  })
  it('kvar provjere prijave ne zaustavlja prijavu greške', async () => {
    mocks.getUser.mockRejectedValue(new Error('x'))
    expect((await prijavi(post(good))).status).toBe(201)
  })
  it.each([
    ['ana@primjer.hr', 'Javi mi na [uklonjeno] hvala'], ['091 234 5678', 'Javi mi na [uklonjeno] hvala'],
    ...['+385 91/234-5678', '091.234.5678', '(091) 234 5678', '091 / 234 5678', '091 - 234 - 5678', '+385 (0)91 234 5678', '385912345678', '01 234 5678', '+43 660 1234567',
      '091–234–5678', '091_234_5678', 'ivan @ gmail.com', 'ivan(at)gmail.com', 'ivan at gmail.com', 'ivan  at  proton.me', '(0)91 234 5678', 'ivan(at)gmail(dot)com', '@šime99', 'ig: marko.h', 'x.com/marko', 'm.me/marko', '@marko.h', 'instagram.com/marko.h', 't.me/marko'].map(v => [v, 'Javi mi na [uklonjeno] hvala']),
    ['tel.0912345678', 'Javi mi na tel.[uklonjeno] hvala'],
    ...['01/02/2026', '00101101', '01011010', '0123456789', '0,1234567', '12.3456789', '0.3333333', '01.02.2026. 5', '0 1 2 3 4 5 6 7', '0011010110110101', 'max.com/2', 'zbroj: 5', '0.5 1.5 2.5 3.5', '0 20 40 60 80 100', '0 1/2 3/4 5/6 7/8', 'good at maths.She is'].map(v => [v, `Javi mi na ${v} hvala`]),
    ['https://x.hr/a?b=1', 'Javi mi na [uklonjeno] hvala'],
    ['2025. i 0,125 ili 1 000 000', 'Javi mi na 2025. i 0,125 ili 1 000 000 hvala'],
  ])('kontakt %s u poruci', async (value, expected) => {
    await prijavi(post({ ...good, poruka: `Javi mi na ${value} hvala` }))
    expect(mocks.rpc.mock.calls[0][1].p_details).toBe(expected)
  })
  it.each([
    { predmet: 'xyz' }, { predmet: ['mat'] }, { izvor: 'igra' }, { zadatak: '' }, { zadatak: 'a b' }, { zadatak: 'a'.repeat(121) },
    { zadatak: 5 }, { vrsta: 'toString' }, { vrsta: ['netocno'] }, { poruka: 7 }, { poruka: 'a'.repeat(301) },
  ])('odbija %j', async over => {
    expect((await prijavi(post({ ...good, ...over }))).status).toBe(400)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
  it('odbija neispravan JSON, prevelik zahtjev i tuđu stranicu', async () => {
    for (const body of ['{', '[]', 'null', JSON.stringify({ ...good, x: 'ž'.repeat(4000) })]) expect((await prijavi(post(body))).status).toBe(400)
    expect((await prijavi(post(good, { 'sec-fetch-site': 'cross-site' }))).status).toBe(403)
  })
  it('granica: četiri različita mjesta, pa 429', async () => {
    mocks.limit.mockResolvedValue({ limited: true, retryAfterSec: 9 })
    const res = await prijavi(post(good))
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('600')
    expect(new Set(mocks.limit.mock.calls.map(c => c[1])).size).toBe(4)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
  it('uz satnu vrijedi i dnevna granica, a mreža ima više mjesta od računa', async () => {
    mocks.limit.mockImplementation(async (_, route) => ({ limited: route.includes(':dan:') }))
    expect((await prijavi(post(good))).status).toBe(429)
    expect(new Set(mocks.limit.mock.calls.map(c => c[2]))).toEqual(new Set([3600_000, 86400_000]))
  })
  it('nulti znak i prepolovljen emoji ne ruše spremanje', async () => {
    await prijavi(post({ ...good, poruka: 'a@b.hr\0' + 'x'.repeat(289) + '😀😀' }))
    const { p_details } = mocks.rpc.mock.calls[0][1]
    expect(p_details.isWellFormed() && !p_details.includes('\0') && p_details.length <= 300).toBe(true)
  })
  it('dnevna granica i kvar baze imaju svoj odgovor', async () => {
    mocks.rpc.mockReturnValueOnce(rpcResult({ data: 'limited', error: null }))
    expect((await prijavi(post(good))).status).toBe(429)
    mocks.rpc.mockReturnValueOnce(rpcResult({ data: null, error: { code: 'PGRST202', message: 'tajna' } }))
    const res = await prijavi(post(good))
    expect(res.status).toBe(503)
    expect(await res.text()).not.toContain('tajna')
  })
})

describe('opis kvara', () => {
  const err = (message, extra = {}) => Object.assign(new Error(message), { stack: '' }, extra)

  it.each([
    ["Cannot read properties of undefined (reading 'Marko_Horvat')", 'Cannot read properties of undefined'],
    ["Cannot set properties of null (setting 'x')", 'Cannot read properties of null'],
    ["undefined is not an object (evaluating 'a.b.c')", 'Cannot read properties of undefined'],
    ['Marko.y is not a function', 'is not a function'],
    ["Can't find variable: foo", 'is not defined'],
    ['Minified React error #418; visit https://react.dev/errors/418?args[]=ana@primjer.hr', 'Minified React error #418'],
    ['Loading chunk 123 failed.\n(error: https://maturiraj.hr/_next/x.js?t=1)', 'Loading chunk failed'],
    [`Unexpected token 'M', "Moj odgovor" is not valid JSON`, 'is not valid JSON'],
    ['Učenik ana@primjer.hr nije pronađen', ''],
    ['Odgovor: Krleža', ''],
  ])('%s', (message, expected) => {
    expect(describeError(err(message), '/discere').message).toBe(expected)
    // Preglednikov opis prolazi isto čišćenje i ne mijenja se.
    expect(cleanReport({ route: '/discere', name: 'Error', message: expected, location: '' }).message).toBe(expected)
  })
  it('kod greške ostaje kad poruka nije poznata', () => {
    expect(describeError({ code: '42P01', message: 'relation "x"' }, '/a').message).toBe('kod 42P01')
    expect(describeError({ code: 'ana@x.hr', message: 'y' }, '/a').message).toBe('')
  })
  it('put nema oznaka osoba ni parametara', () => {
    expect(routeTemplate('/roditelji/dijete/3f2a-11?tab=ana#x')).toBe('/roditelji/dijete/[x]')
    expect(routeTemplate('/obitelj/poziv/aB3dEf')).toBe('/obitelj/poziv/[x]')
    expect(routeTemplate('/skripte/mat/p07')).toBe('/skripte/mat/p07')
    expect(routeTemplate('/profil/marko-horvat/ivana')).toBe('/[x]/[x]/[x]')
    expect(serverRoute('/(app)/api/sim/[subject]/exam/[...key]')).toBe('/api/sim/[subject]/exam/[...key]')
    expect(routeTemplate(undefined)).toBe('/')
  })
  it('mjesto u kodu je samo datoteka, redak i stupac', () => {
    expect(describeError(err('x', { stack: 'Error: ana@x.hr\n at f (https://maturiraj.hr/_next/static/chunks/4bd1b696-abc.js:1:234)' }), '/a').location).toBe('4bd1b696-abc.js:1:234')
    expect(describeError(err('x', { stack: 'Error\n at a (/x/node_modules/next/dist/app-route-turbo.runtime.prod.js:5:9)\n at b (.next/server/chunks/[root-of-the-server]__1v._.js:1:62)' }), '/a').location).toBe('[root-of-the-server]__1v._.js:1:62')
    expect(cleanReport({ route: '/a', location: 'a.js?x=1:1:1' }).location).toBe('')
    expect(cleanReport({ route: '/marko-horvat', name: 'HorvatError', message: 'Marko.Horvat is not defined', location: '192.168.1.20.js:1:1' }))
      .toEqual({ route: '/[x]', name: 'Error', message: 'is not defined', location: '' })
  })
  it('proširenja preglednika i šum se preskaču', () => {
    expect(describeError(err('x', { stack: 'at chrome-extension://abc/a.js:1:1' }), '/a')).toBeNull()
    expect(describeError(err('Script error.'), '/a')).toBeNull()
  })
  it('ruta ponovno čisti ono što pošalje preglednik i uvijek vraća 204', async () => {
    const send = (body, headers) => kvar(post(body, headers))
    expect((await send({ route: '/racun/123456?x=1', name: 'ana', message: 'Odgovor: Krleža', location: '203.0.113.7' })).status).toBe(204)
    expect(mocks.rpc).toHaveBeenCalledWith('record_error_group', {
      p_origin: 'preglednik', p_route: '/racun/[x]', p_name: 'Error', p_message: '', p_location: '', p_count: 1,
    })
    mocks.rpc.mockClear()
    for (const res of [await send('{'), await send({}), await send({ route: '/a' }, { 'sec-fetch-site': 'cross-site' })]) expect(res.status).toBe(204)
    mocks.limit.mockResolvedValue({ limited: true })
    expect((await send({ route: '/a' })).status).toBe(204)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
  it('poslužitelj isti kvar u nizu zapisuje jednom, uz zbroj, i ne baca kad baze nema', async () => {
    vi.useFakeTimers()
    for (let i = 0; i < 5; i++) await recordServerError(err('x is not defined'), '/api/a')
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(10_001)
    await recordServerError(err('x is not defined'), '/api/a')
    expect(mocks.rpc.mock.calls[1][1].p_count).toBe(5)
    mocks.rpc.mockImplementation(() => { throw new Error('nema baze') })
    await expect(recordServerError(err('y is not defined'), '/api/a')).resolves.toBeUndefined()
  })
})

describe('baza', () => {
  let db
  const rows = async (q, p) => (await db.query(q, p)).rows
  const as = async (role, q, p, uid = '') => {
    await db.exec(`savepoint s; set test.uid = '${uid}'; set role ${role}`)
    try {
      const result = await rows(q, p)
      await db.exec('reset role')
      return result
    } catch (error) {
      await db.exec('rollback to s') // vraća i ulogu
      throw error
    }
  }
  const submit = (over = {}) => {
    const r = { s: 'mat', src: 'ispit', q: '2025_ljeto_A:1', reason: 'typo', d: ' tekst ', ...over }
    return as('service_role', 'select public.submit_question_report($1, $2, $3, $4, $5) r', [r.s, r.src, r.q, r.reason, r.d]).then(x => x[0].r)
  }
  const record = (over = {}) => {
    const r = { o: 'preglednik', route: '/discere/[x]', n: 'TypeError', m: 'is not defined', l: 'a.js:1:2', c: 1, ...over }
    return as('service_role', 'select public.record_error_group($1, $2, $3, $4, $5, $6) r', [r.o, r.route, r.n, r.m, r.l, r.c]).then(x => x[0].r)
  }
  const groups = () => rows('select route, message, location, count from maturiraj_admin.error_group order by first_seen, fingerprint')
  const reports = (closed = false, subject = '') => as('authenticated', 'select public.admin_question_reports($1, $2, 0) r', [subject, closed], ADMIN).then(x => x[0].r.rows)

  beforeAll(async () => {
    db = await novaBaza()
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; grant usage on schema auth to anon, authenticated;
      create table auth.users (id uuid primary key, deleted_at timestamptz, is_anonymous boolean, banned_until timestamptz, raw_app_meta_data jsonb);
      create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;
      insert into auth.users (id) values ('${ADMIN}'), ('${ANA}');
      create table public.profiles (id uuid primary key, role text);
      insert into profiles values ('${ADMIN}', 'admin'), ('${ANA}', 'user');
      create schema maturiraj_admin; grant usage on schema maturiraj_admin to authenticated;
      create table public.ab_experiments (id text primary key, name text, description text, variants text[], weights int[], status text);`)
    await db.exec(sql('20260721000000_game_mode_hrv.sql'))
    // Supabase novim tablicama daje prava svim ulogama; migracija ih mora sama suziti.
    await db.exec('grant all on public.game_question_reports to anon, authenticated, service_role')
    await db.exec(`insert into game_question_reports (user_id, question_id, reason) values ('${ANA}', 'hrv:discere:x:1', 'other')`)
    const admin = sql('20261119164003_admin_operations.sql')
    const take = name => admin.match(new RegExp(`create (?:function|table) maturiraj_admin\\.${name}[\\s\\S]*?\\n(?:\\$\\$|\\));`))[0]
    await db.exec(take('operational_event') + take('require_admin'))
    await db.exec(sql('20261226113000_question_reports_all_subjects.sql'))
    await db.exec(sql('20261226114000_error_groups.sql'))
  })
  beforeEach(async () => { await db.exec('begin') })
  afterEach(async () => { await db.exec('rollback') })
  afterAll(() => db.close())

  it('prijava nema račun, a stara prijava iz igre ostaje', async () => {
    expect(await submit()).toBe('ok')
    expect(await rows(`select user_id, subject, source, reason, details, status, created_at = date_trunc('day', now()) as samo_dan from game_question_reports order by source`)).toMatchObject([
      { user_id: ANA, subject: 'hrv', source: 'igra' }, { user_id: null, subject: 'mat', source: 'ispit', reason: 'typo', details: 'tekst', status: 'open', samo_dan: true }])
  })
  it.each([{ s: 'MAT' }, { src: 'igra' }, { src: null }, { q: 'a b' }, { q: null }, { reason: 'x' }, { d: 'a'.repeat(301) }])('odbija %j', async over => {
    await expect(submit(over)).rejects.toThrow()
  })
  it('prima oznaku podzadatka sa zarezom', async () => {
    expect(await submit({ q: '2025_ljeto_A:35,1' })).toBe('ok')
    expect((await prijavi(post({ predmet: 'mat', izvor: 'ispit', zadatak: '2025_ljeto_A:35,1', vrsta: 'drugo' }))).status).toBe(201)
  })
  it('dnevna granica i rok čuvanja', async () => {
    await db.exec(`insert into game_question_reports (question_id, reason, status, created_at) values
      ('star', 'other', 'open', now() - interval '366 days'), ('rijesen', 'other', 'resolved', now() - interval '181 days'), ('otvoren', 'other', 'open', now() - interval '181 days')`)
    await as('service_role', 'select public.purge_expired_reports()')
    expect((await rows(`select question_id from game_question_reports where question_id in ('star', 'rijesen', 'otvoren')`))).toEqual([{ question_id: 'otvoren' }])
    // Prijave iz igre idu svojim putem i ne smiju potrošiti granicu ostalih.
    await db.exec(`insert into game_question_reports (question_id, reason) select 'q' || g, 'other' from generate_series(1, 2000) g`)
    expect(await submit()).toBe('ok')
    await db.exec(`insert into game_question_reports (question_id, reason, source, created_at) select 'q' || g, 'other', 'ispit', date_trunc('day', now()) from generate_series(1, 1999) g`)
    expect(await submit()).toBe('limited')
  })
  it('prima mjesto u kodu poslužitelja', async () => {
    expect(await record({ l: '[root-of-the-server]__1v._.js:1:62' })).toBe(true)
  })
  it('baza prima sve poruke i vrste koje kod može poslati', async () => {
    const poruke = ["Cannot read properties of undefined (reading 'a')", 'null is not an object', 'a is not a function', 'a is not a constructor', 'a is not iterable', 'a is not defined',
      'Minified React error #418;', 'Hydration failed', 'Loading chunk 1', 'Failed to fetch', 'Unexpected token', 'Maximum call stack', 'exceeded the quota', 'Invalid time value', 'timeout']
    for (const m of poruke) {
      const opis = describeError({ message: m }, '/')
      expect(opis.message, m).not.toBe('')
      expect(await record({ m: opis.message, n: opis.name }), m).toBe(true)
    }
    for (const code of ['PGRST202', '42P01', '23505', 'ECONNREFUSED']) expect(await record({ m: describeError({ code }, '/').message })).toBe(true)
    const vrste = readFileSync('lib/analytics/errorReport.js', 'utf8').match(/NAMES = new Set\(\[([\s\S]*?)\]/)[1].match(/\w+/g)
    for (const n of vrste) expect(await record({ n }), n).toBe(true)
  })
  it('istu grešku zbraja, a drugo mjesto u kodu je drugi kvar', async () => {
    await record(); await record({ c: 4 }); await record({ l: 'b.js:9:9' })
    expect((await groups()).map(g => g.count).sort()).toEqual([1, 5])
  })
  it.each([{ m: 'ana@x.hr' }, { m: 'a?b=1' }, { m: '203.0.113.7' }, { m: 'Marko Horvat' }, { m: 'kod EMARKO' }, { n: 'MarkoError' }, { l: '192.168.1.20.js:1:1' }, { route: '/a?b' }, { route: '/ana@x' }, { l: 'https://x' }, { l: '192.168.1.20:1:1' }, { n: 'a b' }, { o: 'x' }])('baza odbija %j', async over => {
    await expect(record(over)).rejects.toThrow(/check constraint/)
  })
  it('najviše 1000 novih vrsta dnevno, postojeće se i dalje broje, staro se briše', async () => {
    await db.exec(`insert into maturiraj_admin.error_group (fingerprint, origin, route, name, message, location, count, first_seen, last_seen) values ('star', 'preglednik', '/', 'Error', '', '', 1, now() - interval '40 days', now() - interval '31 days');
      insert into maturiraj_admin.operational_event values ('k', 'home', 'client_error', null, now() - interval '92 days')`)
    await as('service_role', 'select public.purge_expired_reports()')
    expect(await record()).toBe(true)
    expect(await rows(`select 1 from maturiraj_admin.error_group where fingerprint = 'star' union all select 1 from maturiraj_admin.operational_event`)).toEqual([])
    await db.exec(`insert into maturiraj_admin.error_group (fingerprint, origin, route, name, message, location, count) select 'g' || g, 'preglednik', '/', 'Error', '', '', 1 from generate_series(1, 999) g`)
    expect(await record({ m: 'is not iterable' })).toBe(false)
    expect(await record()).toBe(true)
    expect(await record({ o: 'posluzitelj' })).toBe(true)
  })
  it('administrator vidi prijave i kvarove', async () => {
    await submit(); await submit(); await record()
    expect(await reports()).toHaveLength(3)
    expect(await reports(false, 'mat')).toMatchObject([{ open_for_question: 2 }, { open_for_question: 2 }])
    expect(await reports(true)).toEqual([])
    expect(JSON.stringify(await reports())).not.toContain(ANA)
    const [{ r }] = await as('authenticated', 'select public.admin_error_groups(7, 0) r', [], ADMIN)
    expect(r.rows).toMatchObject([{ route: '/discere/[x]', count: 1 }])
  })
  it.each([
    ['authenticated', "select public.admin_question_reports('', false, 0)", ANA, /Administrator required/],
    ['authenticated', 'select public.admin_error_groups(7, 0)', ANA, /Administrator required/],
    ['anon', 'select public.admin_error_groups(7, 0)', '', /permission denied/],
    ['anon', "select public.submit_question_report('mat', 'ispit', 'q', 'typo', '')", '', /permission denied/],
    ['authenticated', "select public.submit_question_report('mat', 'ispit', 'q', 'typo', '')", ANA, /permission denied/],
    ['authenticated', 'select public.purge_expired_reports()', ANA, /permission denied/],
    ['authenticated', "select public.record_error_group('preglednik', '/', 'Error', '', '', 1)", ANA, /permission denied/],
    ['authenticated', `insert into game_question_reports (user_id, question_id, reason) values ('${ANA}', 'q', 'other')`, ANA, /permission denied/],
    ['anon', 'select * from game_question_reports', '', /permission denied/],
    ['authenticated', 'select * from maturiraj_admin.error_group', ANA, /permission denied/],
    ['service_role', 'select * from maturiraj_admin.error_group', '', /permission denied/],
  ])('%s: %s', async (role, query, uid, error) => {
    await expect(as(role, query, [], uid)).rejects.toThrow(error)
  })
  it('učenik čita samo svoje prijave iz igre', async () => {
    await submit()
    expect(await as('authenticated', 'select question_id from game_question_reports', [], ANA)).toEqual([{ question_id: 'hrv:discere:x:1' }])
    expect(await as('authenticated', 'select question_id from game_question_reports', [], ADMIN)).toEqual([])
  })
})
