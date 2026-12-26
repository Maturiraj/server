import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ admin: vi.fn() }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: mocks.admin }))

import { GET } from '@/app/api/cron/medicinar/weekly-briefings/route'
import { appUrl } from '@/app/utils/appUrl'

const id = n => 'u' + String(n).padStart(4, '0')
const users = count => Array.from({ length: count }, (_, n) => ({
  id: id(n), pro_expires_at: null, user_target_studiji: [{ studij_id: 'staro', active: false }, { studij_id: 'cilj', active: true }],
}))

// Lažni PostgREST: najviše 1000 redaka po odgovoru, kao u supabase/config.toml.
let lease
function database({ profiles = [], briefings = [], error = null, family = [], familyError = null }) {
  lease = null
  mocks.admin.mockReturnValue({
    rpc: async (name, args) => {
      if (name === 'try_cron_lease') {
        if (lease && lease !== args.p_holder) return { data: false, error: null }
        lease = args.p_seconds ? args.p_holder : null
        return { data: true, error: null }
      }
      if (familyError) return { data: null, error: familyError }
      return { data: family.filter(u => !args.p_after || u > args.p_after).slice(0, 1000), error: null }
    },
    from: table => {
      const rows = table === 'profiles' ? profiles : briefings
      const state = { after: null, key: null, cols: '' }
      const query = {
        select: cols => { state.cols = cols; return query },
        eq: () => query,
        order: key => { state.key = key; return query },
        limit: () => query,
        in: async (_, ids) => ({ data: ids.map(user => ({ id: user, user_target_studiji: [{ studij_id: 'cilj', active: true }] })), error: null }),
        gt: (_, value) => { state.after = value; return query },
        then: (resolve, reject) => {
          const found = state.key
            ? [...rows].sort((a, b) => (a[state.key] < b[state.key] ? -1 : 1)).filter(r => state.after === null || r[state.key] > state.after)
            : rows
          // Kao PostgREST: kolona koja nije zatražena ne stiže.
          const page = found.slice(0, 1000).map(({ pro_expires_at, ...r }) => (state.cols.includes('pro_expires_at') ? { ...r, pro_expires_at } : r))
          return Promise.resolve({ data: error ? null : page, error }).then(resolve, reject)
        },
      }
      return query
    },
  })
}

let respond, generated, continued
beforeEach(() => {
  // Pauza između korisnika pomiče sat, ali se ne čeka.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.stubGlobal('setTimeout', (fn, ms = 0) => { vi.setSystemTime(Date.now() + ms); queueMicrotask(fn) })
  vi.stubEnv('CRON_SECRET', 's')
  vi.stubEnv('PARENT_PORTAL_ENABLED', '')
  vi.stubEnv('NEXT_PUBLIC_URL', 'https://test.hr/')
  vi.stubEnv('NEXT_PUBLIC_APP_URL', '')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  generated = []
  continued = []
  respond = () => new Response('{}')
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (url.includes('/briefing/generate')) {
      generated.push(init.headers['X-User-Id'])
      return respond(init.headers['X-User-Id'])
    }
    continued.push(url)
    return new Response('{}')
  }))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

const run = async (url = 'https://test.hr/api/cron/medicinar/weekly-briefings') => {
  const res = await GET(new Request(url, { headers: { authorization: 'Bearer s' } }))
  return { status: res.status, body: await res.json() }
}

describe('weekly-briefings', () => {
  it('staje prije isteka funkcije i nastavlja dok svi nisu gotovi, svakog jednom', async () => {
    database({ profiles: users(23) })
    respond = user => { vi.setSystemTime(Date.now() + 24_000); return new Response('{}', { status: user === id(3) ? 503 : 200 }) }
    const first = await run()
    expect(first.body).toEqual({ processed: 9, failed: 1, remaining: 13 })
    expect(continued[0]).toMatch(/\?niz=[0-9a-f-]{36}&nastavak=0%3Au0009$/)
    await run(continued[0])
    expect((await run(continued[1])).body.remaining).toBe(0)
    expect(continued).toHaveLength(2)
    expect(generated).toEqual(users(23).map(u => u.id))
  })
  it('drugi istodobni poziv ne radi ništa, a nakon kraja posao je opet slobodan', async () => {
    database({ profiles: users(3) })
    const both = await Promise.all([run(), run()])
    expect(both.map(r => r.body)).toContainEqual({ busy: true })
    expect(generated).toHaveLength(3)
    expect((await run()).body).not.toHaveProperty('busy')
  })
  it('čita sve obiteljske korisnike, a njihov kvar ne prikazuje kao uspjeh', async () => {
    vi.stubEnv('PARENT_PORTAL_ENABLED', 'true')
    vi.stubEnv('PARENT_LINKING_V2_ENABLED', 'true')
    const family = Array.from({ length: 1200 }, (_, n) => 'f' + String(n).padStart(4, '0'))
    database({ profiles: users(1), family, briefings: family.slice(0, 1195).map(user_id => ({ user_id })) })
    expect((await run()).body).toMatchObject({ processed: 6, remaining: 0 })
    generated.length = 0
    database({ profiles: users(2), familyError: { message: 'x' } })
    expect(await run()).toMatchObject({ status: 500, body: { processed: 2, incomplete: true } })
  })
  it('istekli Pro ne dobiva pregled, osim ako mu ga daje obitelj', async () => {
    const at = days => new Date(Date.now() + days * 86_400_000).toISOString()
    const profiles = users(5).map((u, n) => ({ ...u, pro_expires_at: [null, at(1), at(-1), at(-1), 'neispravno'][n] }))
    database({ profiles })
    expect((await run()).body).toEqual({ processed: 2, failed: 0, remaining: 0 })
    expect(generated).toEqual([id(0), id(1)])
    vi.stubEnv('PARENT_PORTAL_ENABLED', 'true')
    vi.stubEnv('PARENT_LINKING_V2_ENABLED', 'true')
    generated.length = 0
    database({ profiles, family: [id(1), id(3)] })
    expect((await run()).body).toMatchObject({ processed: 3 })
    expect(generated).toEqual([id(0), id(1), id(3)])
  })
  it('nakon prekida preskače korisnike koji pregled za ovaj tjedan već imaju', async () => {
    database({ profiles: users(5), briefings: [0, 1, 3].map(n => ({ user_id: id(n) })) })
    expect((await run()).body).toEqual({ processed: 2, failed: 0, remaining: 0 })
    expect(generated).toEqual([id(2), id(4)])
    expect(continued).toEqual([])
  })
  it('ne gubi korisnike iza granice od 1000 redaka', async () => {
    database({ profiles: users(1205), briefings: users(1200).map(u => ({ user_id: u.id })) })
    expect((await run()).body).toEqual({ processed: 5, failed: 0, remaining: 0 })
  })
  it.each([
    [503, { code: 'FEATURE_DISABLED' }],
    [401, { error: 'Invalid token' }],
  ])('zajednički kvar (%i) zaustavlja niz', async (status, body) => {
    database({ profiles: users(15) })
    respond = () => new Response(JSON.stringify(body), { status })
    expect((await run()).status).toBe(503)
    expect(generated).toHaveLength(1)
    expect(continued).toEqual([])
  })
  it('greška baze nije uspjeh', async () => {
    database({ error: { message: 'x' } })
    expect((await run()).status).toBe(500)
  })
})

it('adresa aplikacije: NEXT_PUBLIC_URL, stari naziv, pa zadana', () => {
  expect(appUrl()).toBe('https://test.hr')
  vi.stubEnv('NEXT_PUBLIC_URL', '')
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://stari.hr')
  expect(appUrl()).toBe('https://stari.hr')
  vi.stubEnv('NEXT_PUBLIC_APP_URL', '')
  expect(appUrl('http://localhost:3000')).toBe('http://localhost:3000')
})
