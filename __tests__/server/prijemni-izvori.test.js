import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { novaBaza } from './nova-baza.mjs'
import { matchStudij } from '@/lib/prijemni/matcher'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const dir = resolve(process.cwd(), 'supabase/migrations')
const THIS = '20261226050000_prijemni_official_sources.sql'
const sql = file => readFileSync(resolve(dir, file), 'utf8')
const ANA = '00000000-0000-4000-8000-000000000001'

let db, before
const rows = async (q, p) => (await db.query(q, p)).rows
const columns = async () => (await rows(`select column_name from information_schema.columns where table_name = 'studiji_view' order by ordinal_position`)).map(r => r.column_name)

beforeAll(async () => {
  db = await novaBaza()
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz,
      raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $f$ select null::uuid $f$;
    create function auth.role() returns text language sql stable as $f$ select current_user::text $f$;
    create function auth.jwt() returns jsonb language sql stable as $f$ select '{}'::jsonb $f$;
  `)
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql') && f < THIS).sort()) await db.exec(sql(file))
  before = await columns()
  await db.exec('alter view studiji_view set (security_invoker = true)')
  await db.exec(`
    insert into auth.users (id) values ('${ANA}');
    insert into user_target_studiji (user_id, studij_id) values ('${ANA}', 'mef_zg__medlab'), ('${ANA}', 'mef_zg__medicina');
    update pragovi set prag = 640, source_url = 'https://potvrdeno.hr' where studij_id = 'afz__arhitektura' and godina = 2024;`)
  await db.exec(sql(THIS))
  await db.exec(sql(THIS))
}, 60_000)
afterAll(() => db?.close())

describe('prijemni prema službenim izvorima', () => {
  it('svaki prikazani prag ima izvor', async () => {
    expect(await rows('select studij_id, godina from pragovi where prag is not null and source_url is null')).toEqual([])
    expect((await rows('select id, prag_2025 from studiji_view order by id')).map(r => [r.id, Number(r.prag_2025)])).toEqual([
      ['adu__dramaturgija', 716.9], ['adu__gluma', 703.6], ['adu__reziija', 533.2], ['afz__arhitektura', 642.7],
      ['kif__kineziologija', 468.2], ['medri__dentalna', 651.5], ['medri__medicina', 621.9],
      ['mef_zg__medicina', 654.3], ['sfzg__dentalna', 714], ['vef__vet', 503.6]])
  })
  it('postavke pogleda ostaju', async () => {
    expect(await rows(`select reloptions from pg_class where oid = 'studiji_view'::regclass`)).toEqual([{ reloptions: ['security_invoker=true'] }])
  })
  it('ručno potvrđena vrijednost ostaje', async () => {
    expect(await rows(`select prag from pragovi where studij_id = 'afz__arhitektura' and godina = 2024`)).toEqual([{ prag: '640' }])
  })
  it('studiji izvan natječaja nisu u pogledu, a spremljeni cilj je arhiviran, ne obrisan', async () => {
    expect(await rows(`select studij_id, active, archived_reason from user_target_studiji order by studij_id`)).toEqual([
      { studij_id: 'mef_zg__medicina', active: true, archived_reason: null },
      { studij_id: 'mef_zg__medlab', active: false, archived_reason: 'nije_u_natjecaju' }])
    expect(await columns()).toEqual(before)
  })
  it('formule zbrajaju do 1000 bodova', async () => {
    const all = await rows('select id, kalk from studiji_view where kalk is not null order by id')
    expect(all.map(r => r.id)).toEqual(['afz__arhitektura', 'medri__dentalna', 'mef_zg__medicina', 'sfzg__dentalna'])
    for (const { id, kalk } of all) {
      expect({ id, max: kalk.ocjene_max + kalk.polja.reduce((n, p) => n + p.max, 0) + (kalk.posebno?.max ?? 0) }).toEqual({ id, max: 1000 })
    }
  })
  it('aplikacija prepoznaje svako polje formule', async () => {
    const full = Object.fromEntries(['prosjek_r1', 'prosjek_r2', 'prosjek_r3', 'prosjek_r4'].map(k => [k, 5]))
    for (const k of ['mat_a_pct', 'hrv_a_pct', 'eng_a_pct']) full[k] = 100
    full.izborni = { bio: 100, kem: 100, fiz: 100, lik: 100 }
    for (const studij of await rows('select * from studiji_view where kalk is not null')) {
      full.posebne_provjere = { [`zvs_${studij.fakultet_id}`]: 100 }
      const result = matchStudij(studij, full)
      expect({ id: studij.id, bodovi: result.bodovi, missing: result.missing_fields }).toEqual({ id: studij.id, bodovi: 1000, missing: [] })
    }
  })
  it('stari navodi su uklonjeni', async () => {
    const text = JSON.stringify(await rows(`select * from studiji_view where id in ('mef_zg__medicina', 'vef__vet')`))
    expect(text).not.toMatch(/55 ?%|psihomotor/i)
    expect(text).toContain('50,83 %')
  })
})
