import { readFileSync } from 'node:fs'
import { transformWithEsbuild } from 'vite'
import { describe, expect, it, vi } from 'vitest'

// Izvršava stvarnu Edge funkciju: uvozi s mreže zamijenjeni su lažnim klijentima.
async function load(env) {
  const source = readFileSync('supabase/functions/weekly-reminder/index.ts', 'utf8')
    .replace(/^import .*$/gm, '')
  const { code } = await transformWithEsbuild(source, 'index.ts', { sourcemap: false })
  const query = { select: () => query, not: () => query, eq: () => Promise.resolve({ data: [], error: null }) }
  const from = vi.fn(() => query)
  let handler
  const Deno = { env: { get: key => env[key] }, serve: fn => { handler = fn } }
  new Function('Deno', 'createClient', 'Resend', code)(Deno, () => ({ from }), class {})
  return { handler, from }
}

const ENV = { SUPABASE_URL: 'http://x', UNSUBSCRIBE_SECRET: 'u', SUPABASE_SERVICE_ROLE_KEY: 'tajna' }
const call = (handler, authorization, method = 'POST') =>
  handler(new Request('http://x', { method, headers: authorization ? { authorization } : {} }))

describe('weekly-reminder', () => {
  it.each([undefined, 'Bearer ', 'Bearer kriva', 'tajna'])('odbija poziv bez ispravne tajne (%j)', async authorization => {
    const { handler, from } = await load(ENV)
    expect((await call(handler, authorization)).status).toBe(401)
    expect(from).not.toHaveBeenCalled()
  })
  it.each([undefined, ''])('odbija sve kad tajna nije postavljena (%j)', async secret => {
    const { handler, from } = await load({ ...ENV, SUPABASE_SERVICE_ROLE_KEY: secret })
    for (const authorization of [undefined, 'Bearer ', 'Bearer undefined']) {
      expect((await call(handler, authorization)).status).toBe(401)
    }
    expect(from).not.toHaveBeenCalled()
  })
  it('prima samo POST', async () => {
    const { handler, from } = await load(ENV)
    expect((await call(handler, 'Bearer tajna', 'GET')).status).toBe(405)
    expect(from).not.toHaveBeenCalled()
  })
  it('raspored s ispravnom tajnom radi', async () => {
    const { handler, from } = await load(ENV)
    const res = await call(handler, 'Bearer tajna')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: true, sent: 0 })
    expect(from).toHaveBeenCalledWith('profiles')
  })
})
