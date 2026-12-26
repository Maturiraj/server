import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const sql = file => readFileSync('supabase/migrations/' + file, 'utf8')
const ME = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'

let db
const as = async (role, query, params, uid = ME) => {
  await db.exec(`set test.uid = '${uid}'; set role ${role}`)
  try { return (await db.query(query, params)).rows } finally { await db.exec('reset role') }
}
const insert = (role, user = ME) => as(role, `insert into user_compare_sets (user_id, name, studij_ids) values ($1, 'Novo', '{a,b}') returning user_id`, [user])

beforeEach(async () => {
  db = new PGlite()
  // Supabase novoj tablici daje sva prava svim trima ulogama.
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    create schema auth; grant usage on schema auth to anon, authenticated, service_role;
    create table auth.users (id uuid primary key); insert into auth.users values ('${ME}'), ('${OTHER}');
    create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;`)
  await db.exec(sql('20260419000006_user_compare_sets.sql'))
  await db.exec(`insert into user_compare_sets (user_id, name, studij_ids) values ('${ME}', 'Moje', '{a,b}'), ('${OTHER}', 'Tuđe', '{a,c}')`)
})
afterEach(() => db.close())

describe('prava za spremljene usporedbe', () => {
  const migrate = () => db.exec(sql('20261231010000_compare_sets_access.sql'))

  it('korisnik čita i briše samo svoje, a zapisi od prije ostaju', async () => {
    await migrate()
    await migrate()
    expect(await as('authenticated', 'select name from user_compare_sets')).toEqual([{ name: 'Moje' }])
    // Bez returning: inače bi politika čitanja sakrila pogrešnu politiku brisanja.
    await as('authenticated', 'delete from user_compare_sets')
    expect((await db.query('select name from user_compare_sets')).rows).toEqual([{ name: 'Tuđe' }])
  })
  it('sprema i mijenja samo poslužitelj', async () => {
    // Prije migracije klijent sprema sam; zato ona čeka novu rutu.
    expect(await insert('authenticated')).toEqual([{ user_id: ME }])
    await migrate()
    await expect(insert('authenticated')).rejects.toThrow(/permission denied/)
    await expect(as('authenticated', `update user_compare_sets set name = 'x'`)).rejects.toThrow(/permission denied/)
    expect(await insert('service_role')).toEqual([{ user_id: ME }])
    expect(await as('service_role', `update user_compare_sets set name = 'Izmjena' where name = 'Tuđe' returning name`)).toEqual([{ name: 'Izmjena' }])
  })
  it('uloge imaju točno potrebna prava, i kad ih baza ne daje sama', async () => {
    await db.exec('revoke all on user_compare_sets from service_role; grant insert (name), update (name) on user_compare_sets to authenticated')
    await migrate()
    const { rows } = await db.query(`select r, string_agg(p, ',' order by p) p from unnest(array['anon', 'authenticated', 'service_role']) r,
      unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p where has_table_privilege(r, 'user_compare_sets', p) group by r order by r`)
    expect(rows).toEqual([{ r: 'authenticated', p: 'DELETE,SELECT' }, { r: 'service_role', p: 'DELETE,INSERT,SELECT,UPDATE' }])
    expect((await db.query(`select has_any_column_privilege('authenticated', 'user_compare_sets', 'INSERT, UPDATE') p`)).rows).toEqual([{ p: false }])
  })
  it('ni kasnije vraćena prava ne otvaraju upis, a gost nema pristup', async () => {
    await migrate()
    for (const action of ['select', 'delete']) await expect(as('anon', `${action} ${action === 'select' ? '1 ' : ''}from user_compare_sets`, [], '')).rejects.toThrow(/permission denied/)
    await db.exec('grant all on user_compare_sets to anon, authenticated')
    await expect(insert('authenticated')).rejects.toThrow(/row-level security/)
    expect(await as('authenticated', `update user_compare_sets set name = 'x' returning 1`)).toEqual([])
    expect(await as('anon', 'select 1 from user_compare_sets', [], '')).toEqual([])
  })
})
