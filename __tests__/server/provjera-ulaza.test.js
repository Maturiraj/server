import { createECDH } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { novaBaza } from './nova-baza.mjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }))

import { checkRateLimitByKey } from '@/lib/rate-limit'
import { validEndpoint, validKeys } from '@/app/utils/pushSubscription'

const sql = file => readFileSync('supabase/migrations/' + file, 'utf8')
const ME = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'
const p256dh = createECDH('prime256v1').generateKeys('base64url')
const auth = Buffer.alloc(16, 9).toString('base64url')
const good = 'https://fcm.googleapis.com/fcm/send/abc:APA91-x_y'

let db
const rows = async (q, p) => (await db.query(q, p)).rows
const as = async (role, q, p, uid = ME) => {
  await db.exec(`set test.uid = '${uid}'; set role ${role}`)
  try { return await rows(q, p) } finally { await db.exec('reset role') }
}
const add = (over = {}, role = 'authenticated') => {
  const r = { endpoint: good, p256dh, auth_key: auth, studij_ids: ['mef_zg__medicina'], ...over }
  return as(role, 'insert into push_subscriptions (user_id, endpoint, p256dh, auth_key, studij_ids) values ($1, $2, $3, $4, $5) returning id', [ME, r.endpoint, r.p256dh, r.auth_key, r.studij_ids])
}
beforeEach(async () => {
  db = await novaBaza()
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    create schema auth; grant usage on schema auth to authenticated;
    create table auth.users (id uuid primary key); insert into auth.users values ('${ME}'), ('${OTHER}');
    create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;
    create function public.tg_set_updated_at() returns trigger language plpgsql as $f$ begin new.updated_at = now(); return new; end $f$;`)
  await db.exec(sql('20260420000007_push_subscriptions.sql'))
  await db.exec(`create table studiji (id text primary key); insert into studiji values ('m'), ('n')`)
  await db.exec(sql('20260718000001_fix_push_rls.sql'))
  await db.exec(`grant select, insert, update, delete on push_subscriptions to authenticated;
    insert into push_subscriptions (session_id, endpoint, p256dh, auth_key) values ('stari', 'https://stara.test/a', 'x', 'y'), ('dobar', '${good}/stari', '${p256dh}', '${auth}');`)
  await db.exec(sql('20261226080000_input_limits.sql'))
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'tajna')
})
afterEach(async () => { vi.unstubAllEnvs(); vi.restoreAllMocks(); await db.close() })

describe('pretplata na obavijesti', () => {
  const accepted = [good, 'https://updates.push.services.mozilla.com/wpush/v2/gAAAA', 'https://web.push.apple.com/QHx', 'https://wns2-par02p.notify.windows.com/w/?token=BQY%2ba', 'https://fcm.googleapis.com/a?x=/../b', 'https://fcm.googleapis.com/a?x={`|}\\y', 'https://fcm.googleapis.com/a?']
  const refused = [
    'http://fcm.googleapis.com/a', 'https://example.com/a', 'https://127.0.0.1/a', 'https://localhost/a', 'https://fcm.googleapis.com.example.com/a',
    'https://xfcm.googleapis.com/a', 'https://evilpush.apple.com/a', 'https://notify.windows.com/a', 'https://fcm.googleapis.com:8443/a',
    'https://u:p@fcm.googleapis.com/a', 'https://fcm.googleapis.com/', 'https://FCM.googleapis.com/a', ' https://fcm.googleapis.com/a',
    'https://fcm.googleapis.com/a#b', 'https://fcm.googleapis.com/a#', 'https://fcm.googleapis.com\\@example.com/a', 'https://fcm.googleapis.com/a b', 'https://fcm.googleapis.com/a\n',
    'https://fcm.googleapis.com/a/../b', 'https://fcm.googleapis.com/..', 'https://fcm.googleapis.com/?x=1', 'https://fcm.googleapis.com/a?x="', 'https://fcm.googleapis.com/a?x=<', `https://fcm.googleapis.com/${'a'.repeat(1100)}`, '',
  ]
  it.each([...accepted.map(a => [a, true]), ...refused.map(a => [a, false])])('kod i baza jednako ocjenjuju %j → %s', async (endpoint, ok) => {
    expect(validEndpoint(endpoint)).toBe(ok)
    expect(await rows('select public.push_endpoint_valid($1) ok', [endpoint])).toEqual([{ ok }])
  })
  it('izravan upis korisnika prolazi samo s ispravnim podacima', async () => {
    const [{ id }] = await add()
    for (const bad of [{ endpoint: 'https://example.com/a' }, { p256dh: 'abc' }, { auth_key: 'abc' }, { studij_ids: Array(201).fill('a') }, { studij_ids: ['a b'] }, { studij_ids: [null] }]) {
      await expect(add({ endpoint: good + Math.random(), ...bad }), JSON.stringify(bad)).rejects.toThrow(/input_valid/)
    }
    await expect(as('authenticated', 'update push_subscriptions set endpoint = $1 where id = $2', ['https://example.com/a', id])).rejects.toThrow(/input_valid/)
    expect(validKeys(p256dh, auth)).toBe(true)
    expect(validKeys(p256dh, 'abc')).toBe(false)
  })
  it('stari neispravan zapis je ugašen, ispravan ostaje, a nakon čišćenja ograničenje se potvrđuje', async () => {
    expect(await rows('select session_id, active from push_subscriptions order by 1')).toEqual([{ session_id: 'dobar', active: true }, { session_id: 'stari', active: false }])
    const validate = () => db.exec('alter table push_subscriptions validate constraint push_subscriptions_input_valid')
    await expect(validate()).rejects.toThrow(/violated/)
    await db.exec(`delete from push_subscriptions where not public.push_endpoint_valid(endpoint)`)
    await validate()
  })
  it('gasi se nestala i ona koja dugo ne uspijeva, a prolazni ispad je ne gasi', async () => {
    const [{ id }] = await add()
    const result = async outcome => (await as('service_role', 'select public.record_push_result($1, $2) active', [id, outcome]))[0].active
    const later = days => db.exec(`update push_subscriptions set failed_since = failed_since - interval '${days} days', last_failed_on = last_failed_on - ${days} where failed_count > 0`)
    // Osam obavijesti u jednom ispadu je jedan neuspješan dan, i kad se ispad ponovi.
    for (let n = 0; n < 8; n++) expect(await result('failed')).toBe(true)
    await later(20)
    expect(await result('failed')).toBe(true)
    expect(await rows('select failed_count from push_subscriptions where id = $1', [id])).toEqual([{ failed_count: 2 }])
    expect(await result('sent')).toBe(true)
    for (let n = 0; n < 4; n++) { expect(await result('failed')).toBe(true); await later(4) }
    expect(await result('failed')).toBe(false)
    await db.query('update push_subscriptions set active = true where id = $1', [id])
    expect(await result('failed')).toBe(true)
    expect(await result('gone')).toBe(false)
    await expect(as('authenticated', `select public.record_push_result('${id}', 'gone')`)).rejects.toThrow(/permission denied/)
  })
})

describe('pretplata gosta i prijavljenog korisnika', () => {
  const other = createECDH('prime256v1').generateKeys('base64url')
  const save = async (over = {}) => {
    const a = { sid: 'g1', endpoint: good, p256dh, auth, studiji: ['m'], ...over }
    return (await as('service_role', 'select public.save_guest_push($1, $2, $3, $4, $5, $6, $7) r', [a.sid, a.endpoint, a.p256dh, a.auth, a.studiji, 'desktop', 'x'.repeat(900)]))[0].r
  }
  const saved = async () => (await rows('select session_id, p256dh, studij_ids, active, length(user_agent) ua from push_subscriptions where endpoint = $1', [good]))
  it('od istodobnih zahtjeva s različitim ključevima prolazi samo jedan', async () => {
    const results = await Promise.all([save(), save({ sid: 'g2', p256dh: other }), save({ sid: 'g3', auth: 'Q'.repeat(22) })])
    expect(results.sort()).toEqual(['ok', 'refused', 'refused'])
    expect(await saved()).toHaveLength(1)
  })
  it('isti uređaj obnavlja svoj zapis, a drugi ga ne mijenja', async () => {
    await save()
    await db.exec(`update push_subscriptions set active = false, failed_count = 3 where session_id = 'g1'`)
    expect(await save({ sid: 'g2', p256dh: other, studiji: ['n'] })).toBe('refused')
    expect(await saved()).toMatchObject([{ session_id: 'g1', studij_ids: ['m'], active: false }])
    expect(await save({ sid: 'g4', studiji: ['n', 'm', 'n'] })).toBe('ok')
    expect(await saved()).toEqual([{ session_id: 'g4', p256dh, studij_ids: ['m', 'n'], active: true, ua: 512 }])
  })
  it('uređaj odjavljenog korisnika prelazi gostu', async () => {
    await add()
    expect(await save()).toBe('ok')
    expect(await rows('select user_id, session_id from push_subscriptions where endpoint = $1', [good])).toEqual([{ user_id: null, session_id: 'g1' }])
    expect(await as('authenticated', 'select 1 from push_subscriptions')).toEqual([])
  })
  it('odbija nepostojeći studij, neispravan ulaz i klijentski poziv', async () => {
    expect(await save({ studiji: ['m', 'x'] })).toBe('unknown_studij')
    expect(await save({ studiji: null })).toBe('ok')
    await expect(save({ endpoint: 'https://example.com/a' })).rejects.toThrow(/input_valid/)
    await expect(save({ sid: '' })).rejects.toThrow('PUSH_SESSION_REQUIRED')
    await expect(as('anon', `select public.save_guest_push('a', 'b', 'c', 'd', '{}', 'e', 'f')`)).rejects.toThrow(/permission denied/)
  })
  const saveMine = async (over = {}, uid = ME) => {
    const a = { endpoint: good, p256dh, auth, studiji: ['m'], ...over }
    return (await as('authenticated', 'select public.save_my_push($1, $2, $3, $4, $5, $6) r', [a.endpoint, a.p256dh, a.auth, a.studiji, 'd'.repeat(40), 'x'.repeat(900)], uid))[0].r
  }
  const owner = () => rows('select user_id, session_id, studij_ids, active, failed_count from push_subscriptions where endpoint = $1', [good])
  it('gost → prijava → uključivanje: isti zapis prelazi korisniku, koji ga dalje sam mijenja i briše', async () => {
    expect(await saveMine()).toBe('ok')
    expect(await save()).toBe('ok')
    await db.query(`update push_subscriptions set active = false, failed_count = 2, failed_since = now() - interval '30 days', last_failed_on = current_date, platform = 'stara', user_agent = 'stari' where endpoint = $1`, [good])
    // Izravan upis, kakav je klijent dosad radio, RLS odbija.
    await expect(as('authenticated', `insert into push_subscriptions (user_id, endpoint, p256dh, auth_key) values ($1, $2, $3, $4)
      on conflict (endpoint) do update set user_id = excluded.user_id`, [ME, good, p256dh, auth])).rejects.toThrow(/row-level security/)
    expect(await saveMine({ studiji: ['n', 'm', 'n'] })).toBe('ok')
    expect(await owner()).toEqual([{ user_id: ME, session_id: null, studij_ids: ['m', 'n'], active: true, failed_count: 0 }])
    expect(await rows('select failed_since, last_failed_on, platform, length(user_agent) ua from push_subscriptions where endpoint = $1', [good]))
      .toEqual([{ failed_since: null, last_failed_on: null, platform: 'd'.repeat(32), ua: 512 }])
    expect(await as('authenticated', `update push_subscriptions set studij_ids = '{n}' where endpoint = $1 returning studij_ids`, [good])).toEqual([{ studij_ids: ['n'] }])
    expect(await as('authenticated', 'delete from push_subscriptions where endpoint = $1 returning 1 x', [good])).toHaveLength(1)
  })
  it('drugi račun preuzima zapis samo s istim ključevima, a prijašnji ga više ne vidi', async () => {
    await saveMine()
    for (const keys of [{ p256dh: other }, { auth: 'Q'.repeat(22) }]) expect(await saveMine({ ...keys, studiji: ['n'] }, OTHER)).toBe('refused')
    expect(await owner()).toMatchObject([{ user_id: ME, studij_ids: ['m'] }])
    expect(await saveMine({}, OTHER)).toBe('ok')
    expect(await owner()).toMatchObject([{ user_id: OTHER }])
    expect(await as('authenticated', 'select 1 from push_subscriptions')).toEqual([])
  })
  it('korisniku vrijede iste provjere ulaza, a bez prijave nema upisa', async () => {
    expect(await saveMine({ studiji: ['x'] })).toBe('unknown_studij')
    for (const bad of [{ endpoint: 'https://example.com/a' }, { endpoint: good + '#a' }, { p256dh: 'abc' }, { auth: 'abc' }]) await expect(saveMine(bad)).rejects.toThrow(/input_valid/)
    await expect(saveMine({}, '')).rejects.toThrow('PUSH_LOGIN_REQUIRED')
    for (const role of ['anon', 'service_role']) await expect(as(role, `select public.save_my_push('a', 'b', 'c', '{}', 'e', 'f')`)).rejects.toThrow(/permission denied/)
    expect(await owner()).toEqual([])
  })
})

describe('granica po ključu', () => {
  const hash = 'a'.repeat(64)
  const attempt = async (key = hash, route = 'r', ms = 60_000) => (await as('service_role', 'select public.rate_limit_key_try($1, $2, $3) ms', [key, route, ms]))[0].ms
  it('propušta jednom u prozoru, zasebno po ključu i ruti', async () => {
    expect(await attempt()).toBe(0)
    const left = await attempt()
    expect(left).toBeGreaterThan(50_000)
    expect(left).toBeLessThanOrEqual(60_000)
    expect([await attempt('b'.repeat(64)), await attempt(hash, 'druga')]).toEqual([0, 0])
    await db.exec(`update rate_limit_keys set last_request_at = now() - interval '61 seconds'`)
    expect(await attempt()).toBe(0)
  })
  it('istekle zapise briše, a izvornu vrijednost ne može spremiti', async () => {
    await attempt()
    await db.exec(`update rate_limit_keys set expires_at = now() - interval '5 minutes'`)
    await attempt('b'.repeat(64))
    expect(await rows('select key_hash from rate_limit_keys')).toEqual([{ key_hash: 'b'.repeat(64) }])
    await expect(attempt('203.0.113.7')).rejects.toThrow(/check/)
  })
  it('tablicu i funkciju ne može koristiti klijent', async () => {
    for (const role of ['anon', 'authenticated']) {
      await expect(as(role, 'select 1 from rate_limit_keys')).rejects.toThrow(/permission denied/)
      await expect(as(role, `select public.rate_limit_key_try('${hash}', 'r', 1)`)).rejects.toThrow(/permission denied/)
    }
  })
  it('pomoćna funkcija šalje samo sažetak, a bez baze čuva granicu u procesu', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: 1500, error: null })
    expect(await checkRateLimitByKey('203.0.113.7', 'g1', 3000)).toEqual({ limited: true, retryAfterSec: 2 })
    const [name, args] = mocks.rpc.mock.calls[0]
    expect(name).toBe('rate_limit_key_try')
    expect(args).toEqual({ p_key_hash: expect.stringMatching(/^[0-9a-f]{64}$/), p_route: 'g1', p_window_ms: 3000 })
    expect(JSON.stringify(args)).not.toContain('203.0.113.7')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'x' } })
    expect((await checkRateLimitByKey('k', 'g2', 3000)).limited).toBe(false)
    expect((await checkRateLimitByKey('k', 'g2', 3000)).limited).toBe(true)
  })
  it('memorija procesa je ograničena i dok baza radi, a aktivni ključ ostaje', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.rpc.mockResolvedValue({ data: 0, error: null })
    await checkRateLimitByKey('stalni', 'g3', 60_000)
    await checkRateLimitByKey('stari', 'g3', 60_000)
    for (let n = 0; n < 5000; n++) {
      if (n === 2500) { vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 1000 }); await checkRateLimitByKey('stalni', 'g3', 60_000) }
      await checkRateLimitByKey('k' + n, 'g3', 60_000)
    }
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '42883', message: 'x' } })
    expect((await checkRateLimitByKey('stalni', 'g3', 60_000)).limited).toBe(true)
    expect((await checkRateLimitByKey('stari', 'g3', 60_000)).limited).toBe(false)
    vi.useRealTimers()
  })
})
