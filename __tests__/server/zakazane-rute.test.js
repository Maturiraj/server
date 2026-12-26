import { existsSync, readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ client: vi.fn(), send: vi.fn() }))
vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.client }))
vi.mock('web-push', () => ({ default: { setVapidDetails: vi.fn(), sendNotification: mocks.send } }))

const id = n => 's' + String(n).padStart(5, '0')
let subs, log, studiji, continued, GET
beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['Date'] })
  for (const [k, v] of Object.entries({
    CRON_SECRET: 's', SUPABASE_URL: 'http://x', SUPABASE_SERVICE_ROLE_KEY: 'k',
    WEB_PUSH_PUBLIC_KEY: 'p', WEB_PUSH_PRIVATE_KEY: 'p', NEXT_PUBLIC_URL: 'https://test.hr',
  })) vi.stubEnv(k, v)
  subs = Array.from({ length: 1230 }, (_, n) => ({ id: id(n), endpoint: id(n), studij_ids: ['m'], active: true }))
  log = new Map()
  studiji = [{ id: 'm', naziv: 'M', fak_short: 'M', ispit_iso: new Date(Date.now() + 86_400_000).toISOString() }]
  const key = c => JSON.stringify([c.subscription_id, c.studij_id, c.kind, c.deadline, c.days_before])
  mocks.client.mockReturnValue({ from: table => {
    if (table === 'push_deadline_log') return {
      upsert: claims => ({ select: async () => {
        const fresh = claims.filter(c => !log.has(key(c)))
        fresh.forEach(c => log.set(key(c), c))
        return { data: fresh, error: null }
      } }),
      delete: () => ({ match: async c => { log.delete(key(c)) } }),
    }
    const state = { after: '', limit: 1000 }
    const q = {
      select: () => q, order: () => q,
      eq: (col, value) => { state.id = col === 'id' && value; return q },
      gt: (_, value) => { state.after = value; return q },
      limit: n => { state.limit = Math.min(n, 1000); return q },
      update: patch => { state.patch = patch; return q },
      then: (ok, no) => {
        if (state.patch) Object.assign(subs.find(s => s.id === state.id), state.patch)
        const rows = table === 'studiji_view' ? studiji : subs.filter(s => s.active && s.id > state.after).slice(0, state.limit)
        return Promise.resolve({ data: rows.map(r => ({ ...r })), error: null }).then(ok, no)
      },
    }
    return q
  } })
  mocks.send.mockReset().mockResolvedValue({})
  continued = []
  vi.stubGlobal('fetch', vi.fn(async url => { continued.push(url); return new Response('{}') }))
  ;({ GET } = await import('@/app/api/push/send-deadline-reminders/route'))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals() })

const run = async (url = 'https://test.hr/api/push/send-deadline-reminders') =>
  (await GET(new Request(url, { headers: { authorization: 'Bearer s' } }))).json()
const sent = () => mocks.send.mock.calls.map(c => c[0].endpoint)

describe('podsjetnici za rokove', () => {
  it('šalju svima, i iza granice od 1000 redaka', async () => {
    expect(await run()).toMatchObject({ sent: 1230, failed: 0 })
    expect(new Set(sent()).size).toBe(1230)
    expect(continued).toEqual([])
  })
  it('kad ponestane vremena nastavljaju u novom pozivu, svaka jednom', async () => {
    studiji = ['m', 'n', 'o'].map(id => ({ ...studiji[0], id, prijava_do_iso: studiji[0].ispit_iso }))
    subs = subs.slice(0, 50).map(s => ({ ...s, studij_ids: ['m', 'n', 'o'] }))
    const start = Date.now()
    let n = 0
    mocks.send.mockImplementation(async () => { if (++n % 20 === 0) vi.setSystemTime(Date.now() + 5_000) })
    expect(await run()).toMatchObject({ continued: true })
    expect(Date.now() - start).toBeLessThan(55_000)
    for (let k = 0; k < continued.length; k++) await run(continued[k])
    expect(continued.length).toBeGreaterThan(0)
    const all = mocks.send.mock.calls.map(c => c[0].endpoint + JSON.parse(c[1]).tag)
    expect(all).toHaveLength(300)
    expect(new Set(all).size).toBe(300)
  })
  it('ponovljeni i istodobni pozivi ne šalju dvaput', async () => {
    const both = await Promise.all([run(), run()])
    expect(both[0].sent + both[1].sent).toBe(1230)
    expect(await run()).toMatchObject({ sent: 0, skipped: 1230 })
  })
  it('poslužitelj koji ne završava odgovor ne zaustavlja ostale', async () => {
    vi.stubGlobal('setTimeout', (fn, ms) => globalThis.setImmediate(fn, ms))
    subs = subs.slice(0, 3)
    mocks.send.mockReturnValueOnce(new Promise(() => {}))
    expect(await run()).toMatchObject({ sent: 2, failed: 1 })
  })
  it('neuspjela obavijest ne blokira ostale i šalje se ponovno', async () => {
    studiji = ['m', 'n'].map(id => ({ ...studiji[0], id }))
    subs = [{ ...subs[0], studij_ids: ['m', 'n'] }]
    mocks.send.mockRejectedValueOnce(new Error('x'))
    expect(await run()).toMatchObject({ sent: 1, failed: 1 })
    expect(await run()).toMatchObject({ sent: 1, skipped: 1 })
  })
})

it('svaki raspored u vercel.json ima rutu koja prima GET i traži CRON_SECRET', () => {
  for (const { path } of JSON.parse(readFileSync('vercel.json', 'utf8')).crons) {
    const file = `app${path}/route.js`
    expect(existsSync(file), file).toBe(true)
    const source = readFileSync(file, 'utf8')
    expect(source).toMatch(/export async function GET/)
    expect(source).toContain('CRON_SECRET')
  }
})
