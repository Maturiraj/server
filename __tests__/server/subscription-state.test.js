import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { novaBaza } from './nova-baza.mjs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const dir = resolve(process.cwd(), 'supabase/migrations')
const ANA = '00000000-0000-4000-8000-000000000001'
const LUKA = '00000000-0000-4000-8000-000000000002'
const NEMA = '00000000-0000-4000-8000-000000000009'

let db
const rows = async (sql, params) => (await db.query(sql, params)).rows
// Kao poslužitelj, da se provjere i prava.
const server = async (sql, params) => {
  await db.exec('set role service_role')
  try { return await rows(sql, params) } finally { await db.exec('reset role') }
}
const apply = (sub, plan, status, days, user = ANA) => server(
  `select plan_type from public.apply_subscription_state($1, $2, 'cus_1', $3, $4, now() + make_interval(days => $5))`,
  [user, sub, plan, status, days]).then(r => r[0].plan_type)
const cancel = async sub => (await server('select public.deactivate_subscription($1) ok', [sub]))[0].ok
const profile = async (user = ANA) => (await rows('select plan_type, pro_expires_at from profiles where id = $1', [user]))[0]

beforeAll(async () => {
  db = await novaBaza()
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz default now(),
      raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $f$ select null::uuid $f$;
    create function auth.role() returns text language sql stable as $f$ select current_user::text $f$;
    create function auth.jwt() returns jsonb language sql stable as $f$ select '{}'::jsonb $f$;
  `)
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await db.exec(readFileSync(resolve(dir, file), 'utf8'))
  await db.exec(`insert into auth.users (id, email) values ('${ANA}', 'ana@x.hr'), ('${LUKA}', 'luka@x.hr')`)
}, 60_000)
afterAll(() => db?.close())
beforeEach(() => db.exec('delete from subscriptions; update profiles set plan_type = null, pro_expires_at = null'))

describe('stanje pretplate', () => {
  it('upisuje pretplatu i plan, a ponovljeni događaj ne dodaje redak', async () => {
    expect(await apply('a', 'starter', 'active', 30)).toBe('starter')
    expect(await apply('a', 'pro', 'active', 30)).toBe('pro')
    expect(await rows('select plan, status from subscriptions')).toEqual([{ plan: 'pro', status: 'active' }])
    expect((await profile()).pro_expires_at).toBeInstanceOf(Date)
  })
  it('niža, neaktivna ili istekla pretplata ne mijenja bolji plan', async () => {
    await apply('pro', 'pro', 'active', 30)
    expect(await apply('niza', 'starter', 'active', 300)).toBe('pro')
    expect(await apply('druga', 'pro', 'past_due', 30)).toBe('pro')
    await apply('pro', 'pro', 'active', -1)
    expect((await profile()).plan_type).toBe('starter')
  })
  it('kod istog plana vrijedi kasniji istek, a bez isteka je najkasniji', async () => {
    await apply('a', 'pro', 'active', 10)
    await apply('b', 'pro', 'trialing', 20)
    expect((await profile()).pro_expires_at - Date.now()).toBeGreaterThan(15 * 86400_000)
    await apply('c', 'pro', 'active', null)
    expect((await profile()).pro_expires_at).toBeNull()
  })
  it('otkaz jedne zadržava drugu, otkaz zadnje briše plan', async () => {
    await apply('a', 'pro', 'active', 30)
    await apply('b', 'starter', 'active', 30)
    expect(await cancel('a')).toBe(true)
    expect((await profile()).plan_type).toBe('starter')
    expect(await cancel('b')).toBe(true)
    expect(await profile()).toEqual({ plan_type: null, pro_expires_at: null })
    expect(await cancel('nepoznata')).toBe(false)
  })
  // Prvi je oblik indeksa na postojećoj bazi, drugi je stroži.
  describe.each(['user_id, plan, status', 'user_id, plan'])('uz jedinstveni indeks (%s)', columns => {
    beforeAll(() => db.exec(`create unique index subscriptions_one_active_plan_per_user_idx on public.subscriptions (${columns})
      where status in ('active', 'trialing')`))
    afterAll(() => db.exec('drop index public.subscriptions_one_active_plan_per_user_idx'))
    const state = async () => Object.fromEntries((await rows('select stripe_subscription_id id, status, held_status from subscriptions'))
      .map(r => [r.id, r.status === 'held' ? `čeka:${r.held_status}` : r.status]))
    const daysLeft = async () => Math.round(((await profile()).pro_expires_at - Date.now()) / 86400_000)

    it('nova pretplata istog plana zamjenjuje staru, i kad događaji stignu obratno', async () => {
      for (const order of [['stara', 'nova'], ['nova', 'stara'], ['stara', 'nova', 'stara', 'nova', 'stara']]) {
        await db.exec('delete from subscriptions')
        for (const id of order) expect(await apply(id, 'pro', 'active', id === 'nova' ? 30 : 10)).toBe('pro')
        expect(await state()).toEqual({ stara: 'čeka:active', nova: 'active' })
        expect(await daysLeft()).toBe(30)
      }
    })
    it('otkaz stare ne dira novu, a otkaz nove vraća staru koja još traje', async () => {
      await apply('stara', 'pro', 'trialing', 10); await apply('nova', 'pro', 'active', 30)
      expect(await cancel('nova')).toBe(true)
      expect(await state()).toEqual({ stara: 'trialing', nova: 'inactive' })
      expect(await daysLeft()).toBe(10)
      await apply('nova', 'pro', 'active', 30)
      expect(await cancel('stara')).toBe(true)
      expect(await state()).toEqual({ stara: 'inactive', nova: 'active' })
      expect(await cancel('nova')).toBe(true)
      expect(await state()).toEqual({ stara: 'inactive', nova: 'inactive' })
      expect((await profile()).plan_type).toBeNull()
    })
    it('probna koja prelazi u plaćenu ne sudara se s drugom aktivnom', async () => {
      await apply('a', 'pro', 'active', 30)
      await apply('b', 'pro', 'trialing', 10)
      await apply('b', 'pro', 'active', 40)
      expect(await state()).toEqual({ a: 'čeka:active', b: 'active' })
      expect(await daysLeft()).toBe(40)
    })
    it('neplaćena nova pretplata ne zatvara staru, a stara koja prestane ne vraća se', async () => {
      await apply('stara', 'pro', 'active', 10)
      expect(await apply('nova', 'pro', 'incomplete', 30)).toBe('pro')
      expect(await state()).toEqual({ stara: 'active', nova: 'incomplete' })
      await apply('nova', 'pro', 'active', 30)
      await apply('stara', 'pro', 'past_due', 10)
      await cancel('nova')
      expect(await state()).toEqual({ stara: 'past_due', nova: 'inactive' })
    })
    it('promjena plana oslobađa mjesto pričuvnoj, a planovi i korisnici ne smetaju jedni drugima', async () => {
      await apply('a', 'pro', 'active', 30); await apply('b', 'pro', 'active', 10); await apply('l', 'pro', 'active', 5, LUKA)
      expect(await apply('a', 'starter', 'active', 30)).toBe('pro')
      expect(await state()).toEqual({ a: 'active', b: 'active', l: 'active' })
      expect(await daysLeft()).toBe(10)
      expect(await apply('b', 'starter', 'active', 40)).toBe('starter')
      expect(await state()).toEqual({ a: 'čeka:active', b: 'active', l: 'active' })
    })
    it('izravan upis drugog statusa poništava čekanje', async () => {
      await apply('stara', 'pro', 'active', 10); await apply('nova', 'pro', 'active', 30)
      await db.exec(`update subscriptions set status = 'past_due' where stripe_subscription_id = 'stara'`)
      await cancel('nova')
      expect(await state()).toEqual({ stara: 'past_due', nova: 'inactive' })
      expect((await profile()).plan_type).toBeNull()
    })
    it('jednak istek i pretplate bez isteka ostavljaju točno jednu aktivnu', async () => {
      for (const id of ['a', 'b', 'c']) await apply(id, 'pro', 'active', null)
      expect(Object.values(await state()).sort()).toEqual(['active', 'čeka:active', 'čeka:active'])
      expect((await profile()).pro_expires_at).toBeNull()
    })
  })
  it('neispravan ulaz, nepoznat korisnik i tuđa pretplata ne mijenjaju ništa', async () => {
    await apply('a', 'pro', 'active', 30)
    await expect(apply('b', 'free', 'active', 30)).rejects.toThrow('BILLING_STATE_INVALID')
    await expect(apply('b', 'pro', 'canceled', 30)).rejects.toThrow('BILLING_STATE_INVALID')
    await expect(apply('b', 'pro', 'active', 30, NEMA)).rejects.toThrow('BILLING_PROFILE_NOT_FOUND')
    await expect(apply('a', 'starter', 'active', 30, LUKA)).rejects.toThrow('BILLING_OWNER_MISMATCH')
    expect(await rows('select user_id, plan from subscriptions')).toEqual([{ user_id: ANA, plan: 'pro' }])
    expect((await profile(LUKA)).plan_type).toBeNull()
  })
  it('svaka funkcija prvo zaključava profil', async () => {
    // PGlite ima jednu vezu, pa se zaključavanje provjerava u tijelu funkcije.
    const fns = await rows(`select proname, prosrc from pg_proc where proname in ('refresh_profile_plan', 'apply_subscription_state', 'deactivate_subscription')`)
    expect(fns).toHaveLength(3)
    for (const { proname, prosrc } of fns) {
      const lock = prosrc.search(/from public\.profiles p where p\.id = \w+ for update/)
      expect(lock, proname).toBeGreaterThan(-1)
      expect(prosrc.search(/insert into|update public\./), proname).toBeGreaterThan(lock)
    }
  })
  it('poziva ih samo poslužitelj', async () => {
    const fns = ['refresh_profile_plan(uuid)', 'apply_subscription_state(uuid,text,text,text,text,timestamptz)', 'deactivate_subscription(text)']
    for (const role of ['anon', 'authenticated']) for (const fn of fns) {
      expect(await rows(`select has_function_privilege('${role}', 'public.${fn}', 'execute') ok`), `${role} ${fn}`).toEqual([{ ok: false }])
    }
  })
})
