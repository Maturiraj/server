import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ admin: vi.fn() }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: mocks.admin }))

import { GET } from '@/app/api/cron/medicinar/weekly-briefings/route'
import { appUrl } from '@/app/utils/appUrl'

const id = n => 'u' + String(n).padStart(4, '0')
const users = count => Array.from({ length: count }, (_, n) => ({
  id: id(n), user_target_studiji: [{ studij_id: 'staro', active: false }, { studij_id: 'cilj', active: true }],
}))

// Lažni PostgREST: najviše 1000 redaka po odgovoru, kao u supabase/config.toml.
function database({ profiles = [], briefings = [], error = null }) {
  mocks.admin.mockReturnValue({
    from: table => {
      const rows = table === 'profiles' ? profiles : briefings
      const state = { after: null, key: null }
      const query = {
        select: () => query,
        eq: () => query,
        order: key => { state.key = key; return query },
        limit: () => query,
        gt: (_, value) => { state.after = value; return query },
        then: (resolve, reject) => {
          const found = state.key
            ? [...rows].sort((a, b) => (a[state.key] < b[state.key] ? -1 : 1)).filter(r => state.after === null || r[state.key] > state.after)
            : rows
          return Promise.resolve({ data: error ? null : found.slice(0, 1000), error }).then(resolve, reject)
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
  it('obrađuje jednu seriju i nastavlja dok svi nisu gotovi, svakog jednom', async () => {
    database({ profiles: users(23) })
    respond = user => new Response('{}', { status: user === id(3) ? 503 : 200 })
    const first = await run()
    expect(first.body).toEqual({ processed: 9, failed: 1, remaining: 13 })
    expect(continued).toEqual(['https://test.hr/api/cron/medicinar/weekly-briefings?nastavak=0%3Au0009'])
    await run(continued[0])
    expect((await run(continued[1])).body.remaining).toBe(0)
    expect(continued).toHaveLength(2)
    expect(generated).toEqual(users(23).map(u => u.id))
  })
  it('nakon prekida preskače korisnike koji pregled za ovaj tjedan već imaju', async () => {
    database({ profiles: users(5), briefings: [0, 1, 3].map(n => ({ user_id: id(n) })) })
    expect((await run()).body).toEqual({ processed: 2, failed: 0, remaining: 0 })
    expect(generated).toEqual([id(2), id(4)])
    expect(continued).toEqual([])
  })
  it('ne gubi korisnike iza granice od 1000 redaka', async () => {
    database({ profiles: users(1205) })
    expect((await run()).body.remaining).toBe(1195)
  })
  it('spori odgovori prekidaju seriju prije isteka funkcije', async () => {
    database({ profiles: users(5) })
    respond = () => { vi.setSystemTime(Date.now() + 26_000); return new Response('{}') }
    expect((await run()).body).toMatchObject({ processed: 1, remaining: 4 })
    expect(continued).toHaveLength(1)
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
