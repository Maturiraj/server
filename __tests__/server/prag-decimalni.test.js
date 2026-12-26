import { readFileSync, readdirSync } from 'node:fs'
import { novaBaza } from './nova-baza.mjs'
import { afterEach, beforeEach, expect, it } from 'vitest'

const dir = 'supabase/migrations/'
const M = '20261226045000_threshold_decimal.sql'
const migration = readFileSync(dir + M, 'utf8')
let db
const rows = async q => (await db.query(q)).rows
const pogled = async () => ({
  stupci: (await rows(`select attname::text n, format_type(atttypid, atttypmod) t from pg_attribute where attrelid = 'studiji_view'::regclass and attnum > 0 order by attnum`)),
  prava: await rows(`select grantee::regrole::text g, privilege_type p, is_grantable o from pg_class c, aclexplode(c.relacl) where c.oid = 'studiji_view'::regclass and grantee <> 0 order by 1, 2`),
  postavke: (await rows(`select reloptions o from pg_class where oid = 'studiji_view'::regclass`))[0].o,
  redaka: await rows('select * from studiji_view order by id'),
})
beforeEach(async () => {
  db = await novaBaza()
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $f$ select null::uuid $f$;
    create table profiles (id uuid, role text);`)
  for (const f of ['20260418000001_prijemni_fakulteti_studiji.sql', '20260418000002_prijemni_seed.sql', '20260419000004_prijemni_staging_audit.sql']) await db.exec(readFileSync(dir + f, 'utf8'))
}, 60_000)
afterEach(() => db.close())

it('prag čuva decimale u tablici, uvozu, pogledu i API-ju', async () => {
  await db.exec(migration)
  await db.exec(migration)
  await db.exec(`update pragovi set prag = 654.3 where studij_id = 'mef_zg__medicina' and godina = 2025;
    insert into pragovi_staging (run_id, studij_naziv, godina, prag, source) values (gen_random_uuid(), 'x', 2025, 654.3, 's')`)
  // PostgREST šalje to_json: broj, ne tekst.
  expect((await rows(`select to_json(v)->'prag_2025' as p, json_typeof(to_json(v)->'prag_2025') t from studiji_view v where id = 'mef_zg__medicina'`))).toEqual([{ p: 654.3, t: 'number' }])
  expect((await rows('select prag from pragovi_staging'))).toEqual([{ prag: '654.3' }])
  expect(await rows(`select 654.1 >= prag ispod, 654.3 >= prag na, 654 >= prag cijeli from pragovi where studij_id = 'mef_zg__medicina' and godina = 2025`)).toEqual([{ ispod: false, na: true, cijeli: false }])
})
it('više od jedne decimale odbija se, a ne zaokružuje', async () => {
  await db.exec(migration)
  await expect(db.exec(`update pragovi set prag = 654.25 where studij_id = 'mef_zg__medicina' and godina = 2025`)).rejects.toThrow(/pragovi_prag_decimala/)
  await expect(db.exec(`insert into pragovi_staging (run_id, studij_naziv, godina, prag, source) values (gen_random_uuid(), 'x', 2025, 654.25, 's')`)).rejects.toThrow(/pragovi_staging_prag_decimala/)
  await db.exec(`update pragovi set prag = 654.30 where studij_id = 'mef_zg__medicina' and godina = 2025; update pragovi set prag = null where godina = 2024`)
})
it('postojeće vrijednosti, redoslijed stupaca, prava i postavke pogleda ostaju', async () => {
  await db.exec(`alter view studiji_view set (security_invoker = true); revoke all on studiji_view from anon, authenticated; grant select on studiji_view to authenticated with grant option`)
  const before = await pogled()
  await db.exec(migration)
  const after = await pogled()
  expect(after.prava).toEqual(before.prava)
  expect(after.postavke).toEqual(before.postavke)
  expect(after.stupci).toEqual(before.stupci.map(s => (s.n.startsWith('prag_') ? { ...s, t: 'numeric' } : s)))
  const broj = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k.startsWith('prag_') && v !== null ? Number(v) : v]))
  expect(after.redaka.map(broj)).toEqual(before.redaka)
  expect(after.redaka.length).toBeGreaterThan(5)
})
it('nepoznata ovisnost zaustavlja migraciju bez ikakve izmjene', async () => {
  await db.exec('create view drugi as select id, prag_2025 from studiji_view')
  const before = await pogled()
  await expect(db.exec(migration)).rejects.toThrow(/depend/)
  await db.exec('rollback')
  expect(await pogled()).toEqual(before)
  expect(await rows(`select format_type(atttypid, -1) t from pg_attribute where attrelid = 'pragovi_staging'::regclass and attname = 'prag'`)).toEqual([{ t: 'integer' }])
})
