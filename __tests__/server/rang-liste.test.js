import { readFileSync } from 'node:fs'
import { novaBaza } from './nova-baza.mjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ admin: vi.fn(), tasks: [] }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: mocks.admin }))

vi.mock('next/server', async original => ({ ...await original(), after: task => { mocks.tasks.push(task) } }))

import { POST as subscribe } from '@/app/api/email/rang-liste/route'
import { GET as confirmPage, POST as confirm } from '@/app/api/email/rang-liste/potvrda/route'
import { GET as optOut, POST as oneClick } from '@/app/api/email/rang-liste/odjava/route'
import { POST as send } from '@/app/api/email/rang-liste/posalji/route'
import { EVENTS, TOPICS, hashNetwork } from '@/lib/email/rangListe'

// Rute nad stvarnom migracijom; samo je Resend lažan.
let db, mails, resend
const rows = async (q, p) => (await db.query(q, p)).rows
const asServer = async (q, p) => {
  await db.exec('set role service_role')
  try { return { data: await rows(q, p), error: null } } catch (error) { return { data: null, error } } finally { await db.exec('reset role') }
}
const client = {
  rpc: async (name, args) => {
    const keys = Object.keys(args)
    const { data, error } = await asServer(`select * from public.${name}(${keys.map((k, n) => `${k} => $${n + 1}`).join(', ')})`, Object.values(args))
    return { data: error ? null : name === 'claim_rank_list_batch' ? data : name === 'count_rank_list_waiting' ? data[0] : Object.values(data[0] ?? {})[0], error }
  },
  from: table => ({
    delete: () => ({ eq: (col, value) => asServer(`delete from ${table} where ${col} = $1`, [value]) }),
  }),
}

beforeEach(async () => {
  db = await novaBaza()
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key default gen_random_uuid(), email text);`)
  await db.exec(readFileSync('supabase/migrations/20261226060000_rank_list_notifications.sql', 'utf8'))
  mocks.admin.mockReturnValue(client)
  for (const [k, v] of Object.entries({ RESEND_API_KEY: 'k', UNSUBSCRIBE_SECRET: 'u', CRON_SECRET: 's', RANG_LISTE_SLANJE_ENABLED: 'true', NEXT_PUBLIC_URL: 'https://test.hr' })) vi.stubEnv(k, v)
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-07-16T14:00:00Z') })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mails = []
  resend = () => new Response('{}')
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const res = resend()
    if (res.ok) mails.push(...[JSON.parse(init.body)].flat())
    return res
  }))
})
afterEach(async () => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.useRealTimers(); await db.close() })

const post = async (body, headers = {}) => {
  const res = await subscribe(new Request('https://test.hr/api/email/rang-liste', { method: 'POST', headers: { 'x-forwarded-for': '1.2.3.4', ...headers }, body: JSON.stringify(body) }))
  const reply = await res.json()
  for (const task of mocks.tasks.splice(0)) await task()
  return { status: res.status, ...reply }
}
const V = { teme: ['rang-liste'], dob16: true, privola: true, verzija: 'obavijesti-2026-12' }
const ana = { email: ' Ana@Test.hr ', ...V }
const RANG = 'rang-liste-konacne-ljeto-2027'
const link = (mail, path) => mail.text.match(new RegExp(`https://test\\.hr/api/email/rang-liste/${path}\\?token=\\S+`))[0]
const accept = mail => {
  const form = new FormData()
  form.set('token', new URL(link(mail, 'potvrda')).searchParams.get('token'))
  return confirm(new Request('https://test.hr/x', { method: 'POST', body: form }))
}
const run = async (event = RANG, query = '&slanje=da', authorization = 'Bearer s') => {
  const res = await send(new Request('https://test.hr/x?dogadaj=' + event + query, { method: 'POST', headers: { authorization } }))
  return { status: res.status, ...(await res.json()) }
}

describe('prijava', () => {
  it('sprema privolu i šalje potvrdu, a token čuva samo kao otisak', async () => {
    expect(await post(ana)).toEqual({ status: 'provjeri_email' })
    expect(mails).toHaveLength(1)
    expect(mails[0].to).toBe('ana@test.hr')
    const [row] = await rows('select * from rank_list_subscriptions')
    expect(row).toMatchObject({ email: 'ana@test.hr', requested_topics: ['rang-liste'], requested_version: 'obavijesti-2026-12', topics: null, consent_at: null, confirmed_at: null })
    expect(link(mails[0], 'potvrda')).not.toContain(row.confirm_token_hash)
    expect(JSON.stringify(await rows('select * from rank_list_requests'))).not.toContain('1.2.3.4')
  })
  it.each([
    [{ ...V, email: 'a@x.hr, b@x.hr' }, {}, 400, 'EMAIL_INVALID'],
    [{ ...V, email: 'a@x.hr', privola: undefined }, {}, 400, 'CONSENT_REQUIRED'],
    [{ ...V, email: 'a@x.hr', privola: 'da' }, {}, 400, 'CONSENT_REQUIRED'],
    [{ ...V, email: 'a@x.hr', verzija: 'x' }, {}, 400, 'CONSENT_REQUIRED'],
    [{ ...V, email: 'a@x.hr', dob16: undefined }, {}, 400, 'AGE_REQUIRED'],
    [{ ...V, email: 'a@x.hr', dob16: false }, {}, 400, 'AGE_REQUIRED'],
    [{ ...V, email: 'a@x.hr', dob16: '17' }, {}, 400, 'AGE_REQUIRED'],
    [{ ...V, email: 'a@x.hr', teme: [] }, {}, 400, 'TOPIC_INVALID'],
    [{ ...V, email: 'a@x.hr', teme: ['rang-liste', 'toString'] }, {}, 400, 'TOPIC_INVALID'],
    [null, {}, 400, 'EMAIL_INVALID'],
    [ana, { 'sec-fetch-site': 'cross-site' }, 403, 'FORBIDDEN'],
  ])('odbija %j', async (body, headers, status, code) => {
    expect(await post(body, headers)).toMatchObject({ status, code })
    expect(await rows('select 1 from rank_list_subscriptions')).toEqual([])
  })
  it('bez postavki za email ne sprema ništa', async () => {
    vi.stubEnv('UNSUBSCRIBE_SECRET', '')
    expect((await post(ana)).code).toBe('UNAVAILABLE')
    expect(await rows('select 1 from rank_list_subscriptions')).toEqual([])
  })
  it('ponovljena prijava daje isti odgovor, ali ne šalje novu poruku', async () => {
    await post(ana)
    const pending = await post(ana)
    await accept(mails[0])
    const active = await post(ana)
    expect(active).toEqual(pending)
    expect(mails).toHaveLength(1)
    expect((await rows('select confirmed_at from rank_list_subscriptions'))[0].confirmed_at).not.toBeNull()
  })
  it('nove teme vrijede tek nakon nove potvrde, a odgovor je isti', async () => {
    const first = await post(ana)
    await accept(mails[0])
    await db.exec(`update rank_list_subscriptions set requested_at = now() - interval '2 hours'`)
    expect(await post({ ...ana, teme: ['rezultati', 'rang-liste'] })).toEqual(first)
    const topics = async () => (await rows('select topics, consent_at is not null ok from rank_list_subscriptions'))[0]
    expect(await topics()).toEqual({ topics: ['rang-liste'], ok: true })
    expect(mails[1].text).toContain('rezultati mature')
    await accept(mails[1])
    expect(await topics()).toEqual({ topics: ['rang-liste', 'rezultati'], ok: true })
  })
  it('ograničava broj zahtjeva s iste mreže', async () => {
    for (let n = 0; n < 20; n++) expect((await post({ email: `u${n}@test.hr`, ...V })).status).toBe('provjeri_email')
    expect((await post({ email: 'jos@test.hr', ...V })).code).toBe('TOO_MANY')
    expect((await post({ email: 'jos@test.hr', ...V }, { 'x-forwarded-for': '5.6.7.8' })).status).toBe('provjeri_email')
    expect(mails).toHaveLength(21)
  })
  it('ista adresa dobiva najviše tri potvrde u 7 dana, a prazni zahtjevi ne troše ukupnu granicu', async () => {
    for (let n = 0; n < 6; n++) {
      expect((await post(ana, { 'x-forwarded-for': `10.0.0.${n}` })).status).toBe('provjeri_email')
      await db.exec(`update rank_list_subscriptions set requested_at = now() - interval '2 hours'`)
    }
    expect(mails).toHaveLength(3)
    await db.exec(`insert into rank_list_requests (ip_hash, email_hash, mailed) select 'x', 'y', false from generate_series(1, 1500)`)
    expect((await post({ email: 'luka@test.hr', ...V })).status).toBe('provjeri_email')
    await db.exec(`insert into rank_list_requests (ip_hash, email_hash, mailed) select 'x', 'y', true from generate_series(1, 1000)`)
    expect((await post({ email: 'iva@test.hr', ...V })).code).toBe('TOO_MANY')
  })
  it('IPv6 broji po bloku', () => {
    expect(hashNetwork('2001:db8:1:2::1')).toBe(hashNetwork('2001:0db8:1:2:ffff:1:2:3'))
    expect(hashNetwork('2001:db8:1:2::1')).not.toBe(hashNetwork('2001:db8:1:3::1'))
    expect(hashNetwork('1.2.3.4')).not.toBe(hashNetwork('1.2.3.5'))
  })
  it('odgovor ne čeka slanje', async () => {
    const res = await subscribe(new Request('https://test.hr/x', { method: 'POST', body: JSON.stringify(ana) }))
    expect(res.status).toBe(202)
    expect(fetch).not.toHaveBeenCalled()
    expect(mocks.tasks.splice(0)).toHaveLength(1)
  })
  it('odbijena poruka ne blokira novi pokušaj', async () => {
    resend = () => new Response('{}', { status: 422 })
    expect((await post(ana)).status).toBe('provjeri_email')
    resend = () => new Response('{}')
    await post(ana)
    expect(mails).toHaveLength(1)
  })
})

describe('potvrda i odjava', () => {
  it('otvaranje poveznice ne potvrđuje; potvrđuje tek gumb', async () => {
    await post(ana)
    expect(await (await confirmPage(new Request(link(mails[0], 'potvrda')))).text()).toContain('Imam 16 ili više godina i potvrđujem')
    expect((await run()).poslano).toBe(0)
    expect((await accept(mails[0])).status).toBe(200)
    expect((await accept(mails[0])).status).toBe(200)
    expect((await run()).poslano).toBe(1)
  })
  it('odjava je moguća odmah nakon potvrde, prije prve obavijesti', async () => {
    await post(ana)
    const url = (await (await accept(mails[0])).text()).match(/https:[^"]+odjava[^"]+/)[0]
    expect((await optOut(new Request(url))).status).toBe(200)
    expect(await rows('select 1 from rank_list_subscriptions')).toEqual([])
  })
  it('istekla ili izmišljena poveznica ne vrijedi', async () => {
    await post(ana)
    await db.exec(`update rank_list_subscriptions set requested_at = now() - interval '8 days'`)
    expect((await accept(mails[0])).status).toBe(400)
    expect((await confirmPage(new Request('https://test.hr/x?token="><script>'))).status).toBe(400)
  })
  it('odjava jednim klikom briše samo tu adresu', async () => {
    for (const email of ['ana@test.hr', 'luka@test.hr', 'iva@test.hr']) await post({ email, ...V })
    for (const mail of [...mails]) await accept(mail)
    await run()
    const [first, second] = mails.filter(m => m.headers)
    expect(first.headers['List-Unsubscribe']).toBe(`<${link(first, 'odjava')}>`)
    expect((await optOut(new Request(link(first, 'odjava')))).status).toBe(200)
    expect((await oneClick(new Request(link(second, 'odjava'), { method: 'POST', body: 'List-Unsubscribe=One-Click' }))).status).toBe(200)
    expect(await rows('select 1 from rank_list_subscriptions')).toHaveLength(1)
    expect((await optOut(new Request(link(first, 'odjava').slice(0, -1) + 'x'))).status).toBe(400)
  })
  it('brisanje računa briše i prijavu', async () => {
    await post(ana)
    await db.exec(`insert into auth.users (email) values ('ANA@test.hr'); delete from auth.users`)
    expect(await rows('select 1 from rank_list_subscriptions')).toEqual([])
  })
})

describe('slanje', () => {
  const subscribed = async (n, topics = ['rang-liste']) => db.query(`insert into rank_list_subscriptions
    (email, requested_topics, requested_version, confirm_token_hash, topics, consent_version, consent_at, confirmed_at)
    select 'u' || g || '@test.hr', $2, 'v', 't' || g, $2, 'v', now(), now() from generate_series(1, $1) g`, [n, topics])

  const subscribed2 = () => db.exec(`insert into rank_list_subscriptions
    (email, requested_topics, requested_version, confirm_token_hash, topics, consent_version, consent_at, confirmed_at)
    values ('novi@test.hr', '{rang-liste}', 'v', 'novi', '{rang-liste}', 'v', now(), now())`)

  it('traži tajnu, a bez izričitog slanja samo broji', async () => {
    await subscribed(2)
    expect((await run(RANG, '&slanje=da', 'Bearer x')).status).toBe(401)
    expect(await run(RANG, '')).toEqual({ status: 200, probno: true, otvoreno: true, ceka: 2, nedovrseno: 0 })
    vi.stubEnv('RANG_LISTE_SLANJE_ENABLED', '')
    expect((await run()).status).toBe(503)
    expect(mails).toEqual([])
  })
  it('svakome jednom, i uz istodobne i ponovljene pozive', async () => {
    await subscribed(230)
    const both = await Promise.all([run(), run()])
    expect(both[0].poslano + both[1].poslano).toBe(230)
    expect((await run()).poslano).toBe(0)
    expect(new Set(mails.map(m => m.to)).size).toBe(230)
    expect(mails).toHaveLength(230)
  })
  it('svaki događaj ide svojoj temi i samo u svojem razdoblju', async () => {
    await subscribed(2, ['rezultati'])
    expect((await run()).poslano).toBe(0)
    expect((await run('rezultati-konacni-2027')).poslano).toBe(2)
    expect(await run('rang-liste-privremene-2027')).toMatchObject({ status: 409 })
    expect(await run('toString')).toMatchObject({ status: 400 })
    expect(mails).toHaveLength(2)
  })
  it('odbijenu skupinu vraća u red', async () => {
    await subscribed(3)
    resend = () => new Response('{}', { status: 429 })
    expect(await run()).toMatchObject({ status: 502, odbijeno: 3, ceka: 3, nedovrseno: 0 })
    resend = () => new Response('{}')
    expect(await run()).toMatchObject({ poslano: 3, ceka: 0 })
  })
  const later = () => db.exec(`update rank_list_sends set leased_until = now()`)
  // Resend koji pamti ključeve: isti zahtjev ne šalje ponovno, a drugi sadržaj odbija.
  const resendWithKeys = fail => {
    const seen = new Map()
    const delivered = []
    vi.stubGlobal('fetch', vi.fn(async (_, { headers, body }) => {
      const key = headers['Idempotency-Key'], status = fail()
      if (status && status !== 'izgubljen') return new Response('{}', { status })
      if (seen.has(key) && seen.get(key) !== body) return Response.json({ name: 'invalid_idempotent_request' }, { status: 409 })
      if (!seen.has(key)) { seen.set(key, body); delivered.push(...JSON.parse(body).map(m => m.to)) }
      if (status) throw new DOMException('x', 'TimeoutError')
      return new Response('{}')
    }))
    return delivered
  }

  it('odjava iz skupine s nepotvrđenim ishodom ne zaustavlja ostale', async () => {
    await subscribed(250)
    let n = 0
    const delivered = resendWithKeys(() => (++n <= 2 ? 'izgubljen' : null))
    expect(await run()).toMatchObject({ poslano: 150, nepoznato: 100, nedovrseno: 100, ceka: 0 })
    await db.query('delete from rank_list_subscriptions where email = $1', [delivered[0]])
    await later()
    expect(await run()).toMatchObject({ status: 200, poslano: 99, nedovrseno: 0 })
    expect(delivered).toHaveLength(250)
    expect(new Set(delivered).size).toBe(250)
  })
  it.each([429, 401])('odbijenica (%i) nakon izgubljenog odgovora ne šalje dvaput', async status => {
    await subscribed(3)
    const replies = ['izgubljen', status, status]
    const delivered = resendWithKeys(() => replies.shift())
    expect(await run()).toMatchObject({ nepoznato: 3, ceka: 0, nedovrseno: 3 })
    await later()
    expect(await run()).toMatchObject({ poslano: 3, nedovrseno: 0 })
    expect(delivered).toHaveLength(3)
  })
  it.each([500, 409])('nepotvrđen ishod (%i) ponavlja istu skupinu s istom oznakom', async status => {
    await subscribed(3)
    resend = () => new Response('{}', { status })
    expect(await run()).toMatchObject({ status: 502, nepoznato: 3, ceka: 0, nedovrseno: 3 })
    await subscribed2()
    await later()
    resend = () => new Response('{}')
    expect(await run()).toMatchObject({ status: 200, poslano: 4, ceka: 0, nedovrseno: 0 })
    const sent = fetch.mock.calls.map(([, init]) => [init.headers['Idempotency-Key'], init.body])
    expect(sent).toHaveLength(4)
    expect(sent[1]).toEqual(sent[0])
    expect(sent[2]).toEqual(sent[0])
    expect(sent[3][0]).not.toBe(sent[0][0])
  })
  it('prekinuto slanje nastavlja nakon isteka zakupa, a nakon 23 sata ga samo prijavljuje', async () => {
    await subscribed(2)
    await client.rpc('claim_rank_list_batch', { p_event: RANG, p_topic: 'rang-liste', p_limit: 100 })
    expect(await run()).toMatchObject({ poslano: 0, nedovrseno: 2 })
    await db.exec(`update rank_list_sends set leased_until = now()`)
    expect(await run()).toMatchObject({ poslano: 2, nedovrseno: 0 })
    await db.exec(`update rank_list_sends set sent_at = null, leased_until = now(), started_at = now() - interval '1 day'`)
    expect(await run()).toMatchObject({ poslano: 0, nedovrseno: 2 })
  })
})

it('klijent nema pristup tablicama ni funkcijama', async () => {
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`)
    for (const q of ['select 1 from rank_list_subscriptions', 'select 1 from rank_list_requests', 'select 1 from rank_list_sends', `select * from claim_rank_list_batch('x', 'y', 1)`, `select confirm_rank_list_subscription('x')`]) {
      await expect(db.query(q), q).rejects.toThrow(/permission denied/)
    }
    await db.exec('reset role')
  }
})

it('događaji imaju poznatu temu, a datumi rezultata i kraja prijava slažu se sa službenim kalendarom', () => {
  for (const e of Object.values(EVENTS)) { expect(TOPICS).toHaveProperty(e.tema); expect(e.od <= e.do).toBe(true) }
  const { prvi } = JSON.parse(readFileSync('content/termini/matura-2027.json', 'utf8')).sessions
  expect(EVENTS['rezultati-privremeni-2027'].od).toBe(prvi.preliminaryResults)
  expect(EVENTS['rezultati-privremeni-2027'].do).toBe(prvi.objectionDeadline)
  expect(EVENTS['rezultati-konacni-2027'].od).toBe(prvi.finalResults)
})
