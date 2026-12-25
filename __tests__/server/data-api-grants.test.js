import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'

let pg
const can = async (role, table, privilege) => (await pg.query(
  'select has_table_privilege($1, $2, $3) as ok', [role, 'public.' + table, privilege])).rows[0].ok

beforeAll(async () => {
  pg = new PGlite()
  // Najgori slučaj: stara baza u kojoj su sve uloge dobile sva prava.
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.profiles (id uuid); create table public.subscriptions (id uuid);
    grant all on public.profiles, public.subscriptions to anon, authenticated;`)
  await pg.exec(readFileSync('supabase/migrations/20261226000000_data_api_grants.sql', 'utf8'))
})
afterAll(() => pg.close())

it('anonimni korisnik ne čita ni profile ni pretplate', async () => {
  expect(await can('anon', 'profiles', 'SELECT')).toBe(false)
  for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) expect(await can('anon', 'subscriptions', p)).toBe(false)
})

it('prijavljeni korisnik čita, ali ne može mijenjati pretplatu', async () => {
  expect(await can('authenticated', 'profiles', 'SELECT')).toBe(true)
  expect(await can('authenticated', 'subscriptions', 'SELECT')).toBe(true)
  for (const p of ['INSERT', 'UPDATE', 'DELETE']) expect(await can('authenticated', 'subscriptions', p)).toBe(false)
})

it('poslužitelj može voditi pretplate', async () => {
  expect(await can('service_role', 'profiles', 'SELECT')).toBe(true)
  for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) expect(await can('service_role', 'subscriptions', p)).toBe(true)
})
