import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ admin: vi.fn() }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: mocks.admin }))

import { POST as subscribe } from '@/app/api/email/rang-liste/route'
import { GET as confirmPage, POST as confirm } from '@/app/api/email/rang-liste/potvrda/route'
import { GET as optOut, POST as oneClick } from '@/app/api/email/rang-liste/odjava/route'
import { POST as send } from '@/app/api/email/rang-liste/posalji/route'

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
    return { data: error ? null : name === 'claim_rank_list_batch' ? data : Object.values(data[0] ?? {})[0], error }
  },
  from: table => ({
    delete: () => ({ eq: (col, value) => asServer(`delete from ${table} where ${col} = $1`, [value]) }),
    select: () => ({ not: () => ({ is: async () => {
      const { data, error } = await asServer(`select count(*)::int n from ${table} where confirmed_at is not null and sent_at is null`)
      return { count: data?.[0].n, error }
    } }) }),
  }),
}

beforeEach(async () => {
  db = new PGlite()
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key default gen_random_uuid(), email text);`)
  await db.exec(readFileSync('supabase/migrations/20261226060000_rank_list_notifications.sql', 'utf8'))
  mocks.admin.mockReturnValue(client)
  for (const [k, v] of Object.entries({ RESEND_API_KEY: 'k', UNSUBSCRIBE_SECRET: 'u', CRON_SECRET: 's', RANG_LISTE_SLANJE_ENABLED: 'true', NEXT_PUBLIC_URL: 'https://test.hr' })) vi.stubEnv(k, v)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mails = []
  resend = () => new Response('{}')
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const res = resend()
    if (res.ok) mails.push(...[JSON.parse(init.body)].flat())
    return res
  }))
})
afterEach(async () => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); await db.close() })

const post = async (body, headers = {}) => {
  const res = await subscribe(new Request('https://test.hr/api/email/rang-liste', { method: 'POST', headers: { 'x-forwarded-for': '1.2.3.4', ...headers }, body: JSON.stringify(body) }))
  return { status: res.status, ...(await res.json()) }
}
const ana = { email: ' Ana@Test.hr ', privola: true }
const link = (mail, path) => mail.text.match(new RegExp(`https://test\\.hr/api/email/rang-liste/${path}\\?token=\\S+`))[0]
const accept = mail => {
  const form = new FormData()
  form.set('token', new URL(link(mail, 'potvrda')).searchParams.get('token'))
  return confirm(new Request('https://test.hr/x', { method: 'POST', body: form }))
}
const run = async (query = '?slanje=da', authorization = 'Bearer s') => {
  const res = await send(new Request('https://test.hr/x' + query, { method: 'POST', headers: { authorization } }))
  return { status: res.status, ...(await res.json()) }
}

describe('prijava', () => {
  it('sprema privolu i šalje potvrdu, a token čuva samo kao otisak', async () => {
    expect(await post(ana)).toEqual({ status: 'provjeri_email' })
    expect(mails).toHaveLength(1)
    expect(mails[0].to).toBe('ana@test.hr')
    const [row] = await rows('select * from rank_list_subscriptions')
    expect(row).toMatchObject({ email: 'ana@test.hr', consent_version: 'rang-liste-2026-12', confirmed_at: null })
    expect(link(mails[0], 'potvrda')).not.toContain(row.confirm_token_hash)
    expect(JSON.stringify(await rows('select * from rank_list_requests'))).not.toContain('1.2.3.4')
  })
  it.each([
    [{ email: 'a@x.hr, b@x.hr', privola: true }, {}, 400, 'EMAIL_INVALID'],
    [{ email: 'a@x.hr' }, {}, 400, 'CONSENT_REQUIRED'],
    [{ email: 'a@x.hr', privola: 'da' }, {}, 400, 'CONSENT_REQUIRED'],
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
  it('ograničava broj zahtjeva s iste mreže', async () => {
    for (let n = 0; n < 20; n++) expect((await post({ email: `u${n}@test.hr`, privola: true })).status).toBe('provjeri_email')
    expect((await post({ email: 'jos@test.hr', privola: true })).code).toBe('TOO_MANY')
    expect((await post({ email: 'jos@test.hr', privola: true }, { 'x-forwarded-for': '5.6.7.8' })).status).toBe('provjeri_email')
    expect(mails).toHaveLength(21)
  })
  it('odbijena poruka ne blokira novi pokušaj', async () => {
    resend = () => new Response('{}', { status: 422 })
    expect((await post(ana)).code).toBe('EMAIL_FAILED')
    resend = () => new Response('{}')
    await post(ana)
    expect(mails).toHaveLength(1)
  })
})

describe('potvrda i odjava', () => {
  it('otvaranje poveznice ne potvrđuje; potvrđuje tek gumb', async () => {
    await post(ana)
    expect(await (await confirmPage(new Request(link(mails[0], 'potvrda')))).text()).toContain('Potvrđujem')
    expect((await run()).poslano).toBe(0)
    expect((await accept(mails[0])).status).toBe(200)
    expect((await accept(mails[0])).status).toBe(200)
    expect((await run()).poslano).toBe(1)
  })
  it('istekla ili izmišljena poveznica ne vrijedi', async () => {
    await post(ana)
    await db.exec(`update rank_list_subscriptions set requested_at = now() - interval '8 days'`)
    expect((await accept(mails[0])).status).toBe(400)
    expect((await confirmPage(new Request('https://test.hr/x?token="><script>'))).status).toBe(400)
  })
  it('odjava jednim klikom briše samo tu adresu', async () => {
    for (const email of ['ana@test.hr', 'luka@test.hr', 'iva@test.hr']) await post({ email, privola: true })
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
  const subscribed = async n => db.query(`insert into rank_list_subscriptions (email, consent_version, confirm_token_hash, confirmed_at)
    select 'u' || g || '@test.hr', 'v', 't' || g, now() from generate_series(1, $1) g`, [n])

  it('traži tajnu, a bez izričitog slanja samo broji', async () => {
    await subscribed(2)
    expect((await run('?slanje=da', 'Bearer x')).status).toBe(401)
    expect(await run('')).toEqual({ status: 200, probno: true, ceka: 2 })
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
  it('odbijenu skupinu šalje ponovno, a nepoznat ishod ne', async () => {
    await subscribed(3)
    resend = () => new Response('{}', { status: 429 })
    expect(await run()).toMatchObject({ status: 502, odbijeno: 3, ceka: 3 })
    resend = () => new Response('{}', { status: 500 })
    expect(await run()).toMatchObject({ status: 502, nepoznato: 3, ceka: 0 })
  })
})

it('klijent nema pristup tablicama ni funkcijama', async () => {
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`)
    for (const q of ['select 1 from rank_list_subscriptions', 'select 1 from rank_list_requests', 'select * from claim_rank_list_batch(1)', `select confirm_rank_list_subscription('x')`]) {
      await expect(db.query(q), q).rejects.toThrow(/permission denied/)
    }
    await db.exec('reset role')
  }
})
