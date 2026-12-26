import { readFileSync, readdirSync } from 'node:fs'
import { novaBaza } from './nova-baza.mjs'
import { afterEach, beforeEach, expect, it } from 'vitest'

const dir = 'supabase/migrations/'
const sql = f => readFileSync(dir + f, 'utf8')
const id = n => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
async function baza(last) {
  const db = await novaBaza()
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;
    create function auth.role() returns text language sql stable as $f$ select nullif(current_setting('test.role', true), '') $f$;
    create function auth.jwt() returns jsonb language sql stable as $f$ select jsonb_build_object('email', (select email from auth.users where id = auth.uid())) $f$;
    grant select on auth.users to authenticated;`)
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql') && f <= last).sort()) await db.exec(sql(f))
  return db
}
const kao = async (db, role, uid, q, p) => {
  await db.exec(`set test.uid = '${uid ?? ''}'; set test.role = '${role}'; set role ${role}`)
  try { return (await db.query(q, p)).rows } finally { await db.exec(`reset role; set test.uid = ''; set test.role = ''`) }
}

const M = '20261226190000_child_unlink.sql'
const [DIJETE, MAMA, TATA, STRANAC] = [1, 2, 3, 4].map(id)
let db
const val = (uid, q, p, role = 'authenticated') => kao(db, role, uid, q, p).then(r => Object.values(r[0] ?? { v: undefined })[0])
const veze = uid => val(uid, 'select public.get_my_parent_links()')
const raskini = (uid, link, role) => val(uid, 'select public.leave_parent_link($1)', [link], role)
const vidi = uid => kao(db, 'authenticated', uid, 'select id from parent_children where child_id = $1', [DIJETE]).then(r => r.length)
beforeEach(async () => {
  db = await baza(M)
  await db.exec(`insert into auth.users (id, email, email_confirmed_at) values ${[1, 2, 3, 4].map(n => `('${id(n)}', 'k${n}@test.hr', now())`).join(',')}`)
}, 60_000)
afterEach(() => db.close())

const pozivEpostom = async (parent) => {
  await kao(db, 'authenticated', parent, `insert into parent_children (parent_id, child_email) values ($1, 'k1@test.hr')`, [parent])
  const [{ id: invite }] = await kao(db, 'authenticated', DIJETE, `select id from parent_children where parent_id = $1`, [parent])
  await kao(db, 'authenticated', DIJETE, `select * from public.respond_to_parent_invitation_v2($1, 'accept')`, [invite])
  return invite
}
const obiteljskiPoziv = async (parent) => {
  await val(DIJETE, `select public.set_account_role('student')`).catch(() => {})
  const { token } = await val(DIJETE, 'select public.create_family_invite()')
  if (parent) await val(parent, `select public.respond_to_family_invite($1, 'accept')`, [token])
  return token
}

it('učenik raskida vezu nastalu e-poštom, a roditelj odmah gubi uvid', async () => {
  const link = await pozivEpostom(MAMA)
  expect(await veze(DIJETE)).toMatchObject([{ id: link }])
  expect(Object.keys((await veze(DIJETE))[0]).sort()).toEqual(['id', 'linked_at', 'name'])
  expect(await vidi(MAMA)).toBe(1)
  expect(await raskini(DIJETE, link)).toBe(true)
  expect(await vidi(MAMA)).toBe(0)
  expect(await veze(DIJETE)).toEqual([])
  expect(await raskini(DIJETE, link)).toBe(false)
  // Novi uvid traži novu odluku učenika.
  await kao(db, 'authenticated', MAMA, `insert into parent_children (parent_id, child_email) values ($1, 'k1@test.hr')`, [MAMA])
  expect(await vidi(MAMA)).toBe(0)
})
it('raskida i obiteljsku vezu, samo s odabranim roditeljem, a zajednički plan ostaje', async () => {
  await obiteljskiPoziv(MAMA)
  await obiteljskiPoziv(TATA)
  const stari = await obiteljskiPoziv(null)
  const links = await veze(DIJETE)
  expect(links).toHaveLength(2)
  const { rows: [{ id: mamina }] } = await db.query('select id from parent_children where parent_id = $1', [MAMA])
  expect(await raskini(DIJETE, mamina)).toBe(true)
  expect([await vidi(MAMA), await vidi(TATA)]).toEqual([0, 1])
  expect((await db.query('select count(*)::int n from family_members')).rows).toEqual([{ n: 3 }])
  await expect(val(MAMA, `select public.respond_to_family_invite($1, 'accept')`, [stari])).rejects.toThrow('FAMILY_INVITE_INVALID')
  expect(await vidi(MAMA)).toBe(0)
})
it('dvije veze s istim roditeljem prikazuju se i raskidaju kao jedna', async () => {
  await pozivEpostom(MAMA)
  await db.exec(`update auth.users set email = 'novi@test.hr' where id = '${DIJETE}'`)
  await kao(db, 'authenticated', MAMA, `insert into parent_children (parent_id, child_email) values ($1, 'novi@test.hr')`, [MAMA])
  const [{ id: drugi }] = await kao(db, 'authenticated', DIJETE, `select id from parent_children where status = 'pending'`)
  await kao(db, 'authenticated', DIJETE, `select * from public.respond_to_parent_invitation_v2($1, 'accept')`, [drugi])
  expect(await vidi(MAMA)).toBe(2)
  const links = await veze(DIJETE)
  expect(links).toHaveLength(1)
  expect(await raskini(DIJETE, links[0].id)).toBe(true)
  expect(await vidi(MAMA)).toBe(0)
})
it('ne dira pozive drugih, ni pozive koji nisu za roditelja ili nisu na čekanju', async () => {
  const link = await pozivEpostom(MAMA)
  const familija = '10000000-0000-4000-8000-000000000001'
  await db.exec(`insert into family_accounts (id, created_by) values ('${familija}', '${STRANAC}');
    insert into family_invites (family_id, created_by, role, token_hash, status) values
      ('${familija}', '${STRANAC}', 'parent', 'tudji', 'pending'), ('${familija}', '${DIJETE}', 'student', 'ucenik', 'pending'),
      ('${familija}', '${DIJETE}', 'parent', 'prihvacen', 'accepted'), ('${familija}', '${DIJETE}', 'parent', 'moj', 'pending')`)
  expect(await raskini(DIJETE, link)).toBe(true)
  expect((await db.query('select token_hash t from family_invites order by 1')).rows.map(r => r.t)).toEqual(['prihvacen', 'tudji', 'ucenik'])
})
it('vezu može raskinuti samo učenik iz te veze', async () => {
  const link = await pozivEpostom(MAMA)
  for (const uid of [MAMA, STRANAC]) {
    expect(await raskini(uid, link)).toBe(false)
    expect(await veze(uid)).toEqual([])
  }
  expect(await raskini(null, link)).toBe(false)
  for (const role of ['anon', 'service_role']) {
    await expect(raskini(DIJETE, link, role)).rejects.toThrow(/permission denied/)
    await expect(val(DIJETE, 'select public.get_my_parent_links()', [], role)).rejects.toThrow(/permission denied/)
  }
  expect(await vidi(MAMA)).toBe(1)
})
it('poziv na čekanju nije veza, pa se ovdje ne vidi i ne briše', async () => {
  await kao(db, 'authenticated', MAMA, `insert into parent_children (parent_id, child_email) values ($1, 'k1@test.hr')`, [MAMA])
  const { rows: [{ id: link }] } = await db.query('select id from parent_children')
  expect(await veze(DIJETE)).toEqual([])
  expect(await raskini(DIJETE, link)).toBe(false)
})
