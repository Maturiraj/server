import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { as, migrated } from './baza-studija.mjs'

const migration = readFileSync('supabase/migrations/20261231020000_studiji_read_access.sql', 'utf8')
const ADMIN = '00000000-0000-4000-8000-000000000001'
let db, before
const client = ['anon', 'authenticated']

beforeAll(async () => {
  db = await migrated('20261226110000_free_study_choice.sql')
  before = {
    list: await as(db, 'anon', 'select * from studiji_javno order by id'),
    view: await as(db, 'service_role', 'select * from studiji_view order by id'),
  }
  // Migracija ne smije ovisiti o pravima koja baza možda ne daje sama.
  await db.exec('revoke all on studiji, pragovi, studiji_view, fakulteti, pragovi_id_seq from service_role')
  await db.exec(migration)
  await db.exec(migration)
}, 60_000)
afterAll(() => db?.close())

describe('čitanje studija nakon zatvaranja', () => {
  it.each(client)('%s ne čita prag, gradivo ni opis', async role => {
    for (const q of ['select 1 from pragovi', 'select id from studiji_view', 'select prag_2025 from studiji_view', 'select gradivo from studiji', 'select opis from studiji', 'select * from studiji',
      `select id from studiji where opis like '%a%'`, 'select id from studiji order by gradivo', 'select to_jsonb(s) from studiji s']) {
      await expect(as(db, role, q), q).rejects.toThrow(/permission denied/)
    }
  })
  it.each(client)('%s i dalje čita javni popis i podatke za sliku usporedbe', async role => {
    expect(await as(db, role, 'select * from studiji_javno order by id')).toEqual(before.list)
    expect((await as(db, role, 'select s.id, s.naziv, f.grad, f.sym, f.color from studiji s join fakulteti f on f.id = s.fakultet_id')).length).toBeGreaterThan(5)
  })
  it('klijentu na pogledu i tablicama ostaje samo čitanje javnih stupaca studija', async () => {
    const { rows } = await db.query(`select distinct table_name::text t from information_schema.role_table_grants where grantee in ('anon', 'authenticated') and table_name in ('studiji', 'pragovi', 'studiji_view')`)
    expect(rows).toEqual([])
  })
  it('klijent ne može pisati, a poslužitelj čita sve kao prije i upisuje', async () => {
    for (const role of client) for (const q of [`update studiji set naziv = 'x'`, 'delete from studiji', 'truncate pragovi cascade', `insert into pragovi (studij_id, godina, prag) values ('mef_zg__medicina', 2020, 1)`]) {
      await expect(as(db, role, q), q).rejects.toThrow(/permission denied/)
    }
    expect(await as(db, 'service_role', 'select * from studiji_view order by id')).toEqual(before.view)
    expect(await as(db, 'service_role', `insert into pragovi (studij_id, godina, prag) values ('mef_zg__medicina', 2020, 1) returning prag`)).toEqual([{ prag: '1' }])
    expect((await as(db, 'service_role', 'select opis, gradivo from studiji')).length).toBeGreaterThan(5)
  })
  it('kasnije vraćeno pravo na pogled ili tablicu ne otkriva pragove', async () => {
    await db.exec('grant select on studiji_view, pragovi to anon')
    await expect(as(db, 'anon', 'select prag_2025 from studiji_view')).rejects.toThrow(/permission denied/)
    expect(await as(db, 'anon', 'select prag from pragovi')).toEqual([])
    await db.exec('revoke all on studiji_view, pragovi from anon')
  })
  it('administrator i dalje potvrđuje prag kroz postojeću funkciju', async () => {
    await db.exec(`insert into auth.users (id) values ('${ADMIN}');
      insert into profiles (id) values ('${ADMIN}') on conflict do nothing; update profiles set role = 'admin' where id = '${ADMIN}';
      set test.uid = '${ADMIN}'`)
    const [{ id }] = (await db.query(`insert into pragovi_staging (run_id, studij_id, studij_naziv, godina, prag, source, diff_status) values (gen_random_uuid(), 'mef_zg__medicina', 'Medicina', 2026, 700, 'test', 'new') returning id`)).rows
    expect(await as(db, 'authenticated', 'select apply_staging_row($1) r', [id])).toMatchObject([{ r: { success: true } }])
    expect(await as(db, 'service_role', `select prag from pragovi where godina = 2026`)).toEqual([{ prag: '700' }])
  })
})
