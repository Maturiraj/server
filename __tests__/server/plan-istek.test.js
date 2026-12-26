import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ profile: null, session: { user: { id: 'u' } } }))
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: mocks.session } }) },
    // Kao PostgREST: vraća samo zatražene kolone.
    from: () => ({ select: cols => ({ eq: () => ({ single: async () => ({
      data: mocks.profile && Object.fromEntries(cols.split(',').map(c => [c.trim(), mocks.profile[c.trim()]])),
    }) }) }) }),
  }),
}))

import { getUserPlan } from '@/lib/supabase/pricing'

const day = n => new Date(Date.now() + n * 86_400_000).toISOString()
beforeEach(() => { mocks.session = { user: { id: 'u' } } })

it.each([
  ['pro', null, 'pro'], ['pro', day(1), 'pro'], ['pro', day(-1), 'free'],
  ['starter', day(1), 'standard'], ['starter', day(-1), 'free'], [null, null, 'free'],
])('plan %s s istekom %s je %s', async (plan_type, pro_expires_at, expected) => {
  mocks.profile = { plan_type, pro_expires_at }
  expect(await getUserPlan()).toBe(expected)
})
it('bez profila ili prijave plan je free', async () => {
  mocks.profile = null
  expect(await getUserPlan()).toBe('free')
  mocks.profile = { plan_type: 'pro', pro_expires_at: null }
  mocks.session = null
  expect(await getUserPlan()).toBe('free')
})
