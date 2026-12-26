import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { as, migrated } from './baza-studija.mjs'

const ANA = '00000000-0000-4000-8000-000000000001'
const LUKA = '00000000-0000-4000-8000-000000000002'
const KEY = 'Dentalna medicina_Zagreb'

let db
const claim = (key, user = ANA, role = 'service_role') => as(db, role, 'select public.claim_free_study($1, $2) k', [user, key]).then(r => r[0].k)
beforeAll(async () => {
  db = await migrated('20261226110000_free_study_choice.sql')
  await db.exec(`insert into auth.users (id) values ('${ANA}'), ('${LUKA}')`)
}, 60_000)
afterAll(() => db?.close())

describe('izbor besplatnog studija', () => {
  it('ostaje prvi izbor, zasebno po korisniku', async () => {
    expect(await claim(KEY)).toBe(KEY)
    expect(await claim('Šumarstvo_Zagreb')).toBe(KEY)
    expect(await claim('Šumarstvo_Zagreb', LUKA)).toBe('Šumarstvo_Zagreb')
    expect(await as(db, 'service_role', 'select user_id, studij_key from free_study_choice order by user_id')).toEqual([
      { user_id: ANA, studij_key: KEY }, { user_id: LUKA, studij_key: 'Šumarstvo_Zagreb' }])
  })
  it('odbija neispravan ključ i korisnika', async () => {
    for (const key of [null, '', '  \n', 'x'.repeat(161)]) await expect(claim(key)).rejects.toThrow('FREE_STUDY_INVALID')
    await expect(claim(KEY, null)).rejects.toThrow('FREE_STUDY_INVALID')
    await expect(claim(KEY, '00000000-0000-4000-8000-000000000009')).rejects.toThrow(/foreign key/)
  })
  it('upisuje samo funkcija, a klijent nema nikakav pristup', async () => {
    for (const role of ['anon', 'authenticated']) {
      await expect(claim(KEY, ANA, role)).rejects.toThrow(/permission denied/)
      await expect(as(db, role, 'select 1 from free_study_choice')).rejects.toThrow(/permission denied/)
    }
    for (const q of [`insert into free_study_choice values ('${ANA}', 'x')`, `update free_study_choice set studij_key = 'x'`, 'delete from free_study_choice', 'truncate free_study_choice']) {
      for (const role of ['authenticated', 'service_role']) await expect(as(db, role, q)).rejects.toThrow(/permission denied/)
    }
  })
  it('brisanje računa briše i izbor', async () => {
    await db.query('delete from auth.users where id = $1', [LUKA])
    expect((await db.query('select user_id from free_study_choice')).rows).toEqual([{ user_id: ANA }])
  })
})

describe('javni popis studija', () => {
  it('ima iste studije kao dosadašnji pogled, bez praga, gradiva i opisa', async () => {
    const [mine, old] = [await as(db, 'anon', 'select * from studiji_javno order by id'), await as(db, 'anon', 'select * from studiji_view order by id')]
    expect(mine.length).toBeGreaterThan(5)
    const missing = Object.keys(old[0]).filter(k => !(k in mine[0])).sort()
    expect(missing).toEqual(['created_at', 'gradivo', 'opis', 'prag_2023', 'prag_2024', 'prag_2025', 'updated_at'])
    expect(mine).toEqual(old.map(r => Object.fromEntries(Object.entries(r).filter(([k]) => !missing.includes(k)))))
  })
  it('čita s pravima onoga tko pita i daje samo čitanje, a izbor ima uključen RLS', async () => {
    expect((await db.query(`select relname, reloptions, relrowsecurity rls from pg_class where relname in ('studiji_javno', 'free_study_choice') order by 1`)).rows).toEqual([
      { relname: 'free_study_choice', reloptions: null, rls: true }, { relname: 'studiji_javno', reloptions: ['security_invoker=true'], rls: false }])
    expect((await db.query(`select grantee::text r, string_agg(privilege_type, ',') p from information_schema.role_table_grants
      where table_name = 'studiji_javno' and grantee in ('anon', 'authenticated', 'service_role') group by 1 order by 1`)).rows)
      .toEqual(['anon', 'authenticated', 'service_role'].map(r => ({ r, p: 'SELECT' })))
  })
  it('stara verzija aplikacije čita kao prije', async () => {
    for (const role of ['anon', 'authenticated']) {
      expect((await as(db, role, 'select prag from pragovi where prag is not null')).length).toBeGreaterThan(0)
      expect((await as(db, role, 'select opis, gradivo from studiji')).length).toBeGreaterThan(0)
    }
  })
})
