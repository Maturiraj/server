import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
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
  db = new PGlite()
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
  it('neispravan ulaz, nepoznat korisnik i tuđa pretplata ne mijenjaju ništa', async () => {
    await apply('a', 'pro', 'active', 30)
    await expect(apply('b', 'free', 'active', 30)).rejects.toThrow('BILLING_STATE_INVALID')
    await expect(apply('b', 'pro', 'canceled', 30)).rejects.toThrow('BILLING_STATE_INVALID')
    await expect(apply('b', 'pro', 'active', 30, NEMA)).rejects.toThrow('BILLING_PROFILE_NOT_FOUND')
    await expect(apply('a', 'starter', 'active', 30, LUKA)).rejects.toThrow('BILLING_OWNER_MISMATCH')
    expect(await rows('select user_id, plan from subscriptions')).toEqual([{ user_id: ANA, plan: 'pro' }])
    expect((await profile(LUKA)).plan_type).toBeNull()
  })
  it('poziva ih samo poslužitelj', async () => {
    const fns = ['refresh_profile_plan(uuid)', 'apply_subscription_state(uuid,text,text,text,text,timestamptz)', 'deactivate_subscription(text)']
    for (const role of ['anon', 'authenticated']) for (const fn of fns) {
      expect(await rows(`select has_function_privilege('${role}', 'public.${fn}', 'execute') ok`), `${role} ${fn}`).toEqual([{ ok: false }])
    }
  })
})
