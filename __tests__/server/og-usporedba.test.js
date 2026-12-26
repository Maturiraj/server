import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ image: vi.fn(), from: vi.fn(), select: vi.fn(), result: null }))
vi.mock('next/og', () => ({ ImageResponse: class { constructor(element) { mocks.image(element) } } }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: table => { mocks.from(table); return { select: cols => { mocks.select(cols); return { in: async () => mocks.result } } } } }),
}))

import { GET } from '@/app/api/og/compare/route'

const text = node => node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node)
  : Array.isArray(node) ? node.map(text).join('|') : typeof node.type === 'function' ? text(node.type(node.props)) : text(node.props?.children)
const get = ids => GET(new Request('https://test.hr/api/og/compare?ids=' + ids))
const row = (id, naziv, grad) => ({ id, naziv, prag_2025: 654, upisnih_mjesta: 300, fakulteti: { grad, sym: '🩺', color: '#f87171' } })

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://baza.test')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'k')
  mocks.result = { data: [row('b', 'Medicina', 'Rijeka'), row('a', 'Arhitektura', 'Zagreb')], error: null }
})

it('slika prikazuje naziv i grad redom iz poveznice, bez praga i broja mjesta', async () => {
  await get('a,b')
  const shown = text(mocks.image.mock.calls[0][0])
  expect(shown).toMatch(/Arhitektura\|Zagreb.*Medicina\|Rijeka/)
  expect(shown).toContain('maturiraj.hr/prijemni')
  expect(shown).not.toMatch(/prag|654|300|mjesta/i)
})
it('ne čita pragove ni pogled s pragovima', async () => {
  await get('a,b')
  expect(mocks.from.mock.calls).toEqual([['studiji']])
  expect(mocks.select.mock.calls[0][0]).toBe('id, naziv, fakulteti(grad, sym, color)')
})
it('premalo studija ili kvar baze ne daje sliku', async () => {
  expect((await get('a')).status).toBe(400)
  expect((await get('a,a')).status).toBe(400)
  expect((await get('a,nema')).status).toBe(404)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.result = { data: null, error: { message: 'x' } }
  expect((await get('a,b')).status).toBe(503)
  expect(mocks.image).not.toHaveBeenCalled()
})
