import { readFileSync, readdirSync } from 'node:fs'
import { novaBaza } from './nova-baza.mjs'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'

const dir = 'supabase/migrations/'
const id = (n) => `00000000-0000-4000-8000-00000000000${n}`
const [ANA, IVO, EVA] = [1, 2, 3].map(id)
const H1 = 'a'.repeat(64)
const H2 = 'b'.repeat(64)
const KLJUC = 'koliko iznos zbroj prvih deset clanov aritmetick niz'

let db
const rows = async (q, p) => (await db.query(q, p)).rows
const as = async (role, q, p) => {
  await db.exec(`savepoint s; set role ${role}`)
  try {
    const result = await rows(q, p)
    await db.exec('reset role')
    return result
  } catch (error) {
    await db.exec('rollback to s')
    throw error
  }
}
const srv = (q, p) => as('service_role', q, p)
const source = (over = {}) => {
  const r = { id: 'skripta:mat:nizovi', kind: 'skripta', subject: 'mat', title: 'Nizovi', url: '/skripte/mat', body: 'Zbroj članova aritmetičkog niza.', content_hash: H1, ...over }
  const keys = Object.keys(r)
  return srv(`insert into kb_sources (${keys}) values (${keys.map((_, i) => `$${i + 1}`)})`, Object.values(r))
}
const task = () => source({ id: 'mat:2025_ljeto_A:7', kind: 'zadatak', title: 'Zadatak 7', body: 'Zbroj niza. Službeni odgovor: 55.', exam_key: '2025_ljeto_A', question_id: '7', question_key: KLJUC })
const save = async (over = {}) => {
  const r = { subject: 'mat', task: null, question: 'Što je aritmetički niz?', key: 'aritmetick niz', answer: 'Objašnjenje.', writer: 'haiku', checker: 'sonnet', agrees: true, calc: 'nije_potreban', sources: { 'skripta:mat:nizovi': H1 }, ...over }
  return (await srv('select kb_save_answer($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as s', Object.values(r)))[0].s
}
const taskAnswer = { task: 'mat:2025_ljeto_A:7', question: null, key: null, sources: { 'mat:2025_ljeto_A:7': H1 } }
const answer = async () => (await srv(`select * from kb_get_answer('mat', 'aritmetick niz')`))[0]
const attempt = (over = {}) => {
  const r = { user_id: ANA, subject: 'mat', exam_key: '2025_ljeto_A', pct: 50, exam_mode: true, verified: true, ...over }
  const keys = Object.keys(r)
  return rows(`insert into sim_progress (${keys}) values (${keys.map((_, i) => `$${i + 1}`)})`, Object.values(r))
}
const getTask = async (user = ANA) => (await srv(`select * from kb_get_task($1, 'mat:2025_ljeto_A:7')`, [user]))[0]
const search = async (q = 'nizo:* | zbro:*', subject = 'mat') => (await srv('select id from kb_search($1, $2, $3, 5)', [ANA, subject, q])).map((r) => r.id)

beforeAll(async () => {
  db = await novaBaza()
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, confirmed_at timestamptz, created_at timestamptz default now(),
      deleted_at timestamptz, is_anonymous boolean, banned_until timestamptz, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;
    create function auth.role() returns text language sql stable as $f$ select current_user::text $f$;
    create function auth.jwt() returns jsonb language sql stable as $f$ select '{}'::jsonb $f$;`)
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) await db.exec(readFileSync(dir + file, 'utf8'))
  await db.exec(`insert into auth.users (id, email) values ('${ANA}', 'a@x.hr'), ('${IVO}', 'i@x.hr'), ('${EVA}', 'e@x.hr')`)
}, 60_000)
beforeEach(() => db.exec('begin'))
afterEach(() => db.exec('rollback'))
afterAll(() => db.close())

it('preglednik ne čita bazu znanja i ne zove njezine funkcije', async () => {
  for (const role of ['anon', 'authenticated']) {
    for (const table of ['kb_sources', 'kb_task_shingles', 'kb_answers', 'kb_answer_sources', 'kb_reports']) {
      await expect(as(role, `select * from ${table}`)).rejects.toThrow(/permission denied/)
    }
    await expect(as('service_role', `insert into kb_answers (subject) values ('mat')`)).rejects.toThrow(/permission denied/)
    await expect(as(role, `select * from kb_get_task('${ANA}', 'x')`)).rejects.toThrow(/permission denied/)
    await expect(as(role, `select * from kb_search('${ANA}', 'mat', 'niz', 5)`)).rejects.toThrow(/permission denied/)
  }
})

it('zadatak je zaključan do predaje koju je potvrdio poslužitelj', async () => {
  await task()
  expect(await save(taskAnswer)).toBe('objavljeno')
  const locked = { status: 'zakljucan', title: null, url: null, body: null, answer_id: null, answer: null }
  const mentions = async (...texts) => (await srv('select kb_mentions_locked_task($1, $2::text[]) as x', [ANA, texts]))[0].x

  expect(await getTask()).toEqual(locked)
  await attempt({ verified: false })
  await attempt({ user_id: IVO })
  await attempt({ exam_key: '2024_ljeto_A' })
  await attempt({ exam_mode: false, question_results: { 8: true } })
  expect(await getTask()).toEqual(locked)
  expect(await search()).toEqual([])
  expect(await mentions(`pomozi ${KLJUC} hvala`)).toBe(true)
  // Umetnuta ili promijenjena riječ ne pomaže, a opća pitanja i razasute riječi ne zaključavaju.
  expect(await mentions('koliko iznos zbroj ovih prvih deset clanov aritmetick niz')).toBe(true)
  expect(await mentions('koliko iznos zbroj prvih deset clanov nek niz')).toBe(true)
  expect(await mentions('koliko iznos zbroj prvih deset', 'deset clanov aritmetick niz')).toBe(true)
  expect(await mentions('kako racun zbroj clanov aritmetick niz')).toBe(false)
  expect(await mentions('zbroj je lagan', 'koliko iznos porez', 'prvih deset dana', 'clanov obitelj', 'aritmetick sredin', 'niz')).toBe(false)
  // Drugi broj znači drugi zadatak, a fraza zajednička mnogim zadacima nije zadatak.
  const more = (id, key) => source({ id: `mat:2025_ljeto_A:${id}`, kind: 'zadatak', exam_key: '2025_ljeto_A', question_id: id, question_key: key })
  await more('9', 'rijes jednadzb 2 x 3 7')
  expect(await mentions('molim rijes jednadzb 2 x 3 7')).toBe(true)
  expect(await mentions('rijes jednadzb 5 x 4 9')).toBe(false)
  await more('10', 'koja je od navedenih tvrdnj tocn')
  for (const end of ['za krug', 'za kvadrat', 'za trokut']) await more(`1${end.length}`, `koja je od navedenih tvrdnj tocn ${end}`)
  expect(await mentions('koja je od navedenih tvrdnj tocn')).toBe(false)

  await attempt()
  expect(await getTask()).toMatchObject({ status: 'otkljucan', answer: 'Objašnjenje.' })
  expect((await search('nizo:* | zbro:*')).length).toBeGreaterThan(0)
  expect(await mentions(`pomozi ${KLJUC} hvala`)).toBe(false)
})

it('predan zadatak ne zaključava se zbog istog ili gotovo istog iz drugog ispita, ali ne skriva drugi zadatak', async () => {
  await task()
  await source({ id: 'mat:2024_ljeto_A:3', kind: 'zadatak', exam_key: '2024_ljeto_A', question_id: '3', question_key: KLJUC })
  await source({ id: 'mat:2024_ljeto_A:4', kind: 'zadatak', exam_key: '2024_ljeto_A', question_id: '4', question_key: 'kolik je obujam stosc s polumjer 3 i visin 4' })
  const mentions = async (...texts) => (await srv('select kb_mentions_locked_task($1, $2::text[]) as x', [ANA, texts]))[0].x
  expect(await mentions(KLJUC)).toBe(true)
  await attempt()
  expect(await mentions(KLJUC)).toBe(false)
  expect(await mentions(KLJUC, 'kolik je obujam stosc s polumjer 3 i visin 4')).toBe(true)
  // Dugi zadatak koji se razlikuje samo u jednom broju ostaje zaključan i kad je uz njega zalijepljen predani.
  await source({ id: 'mat:2025_ljeto_A:12', kind: 'zadatak', exam_key: '2025_ljeto_A', question_id: '12', question_key: 'odredit jednadzb tangent na graf funkcij f zadan formul f x 2 x 3 u tock kojoj je apscis jednak x 4' })
  await source({ id: 'mat:2024_ljeto_A:5', kind: 'zadatak', exam_key: '2024_ljeto_A', question_id: '5', question_key: 'odredit jednadzb tangent na graf funkcij f zadan formul f x 2 x 3 u tock kojoj je apscis jednak x 1' })
  expect(await mentions('odredit jednadzb tangent na graf funkcij f zadan formul f x 2 x 3 u tock kojoj je apscis jednak x 4')).toBe(false)
  expect(await mentions('odredit jednadzb tangent na graf funkcij f zadan formul f x 2 x 3 u tock kojoj je apscis jednak x 4', 'odredit jednadzb tangent na graf funkcij f zadan formul f x 2 x 3 u tock kojoj je apscis jednak x 1')).toBe(true)
})

it('popis nizova prati izmjene zadataka, a gradivo ga ne pokreće', async () => {
  await task()
  const count = async () => (await rows('select count(*)::int as n from kb_task_shingles'))[0].n
  expect(await count()).toBe(6)
  await rows('delete from kb_task_shingles')
  await source()
  await srv(`update kb_sources set title = 'Drugi naslov'`)
  expect(await count()).toBe(0)
  await srv(`update kb_sources set question_key = 'kolik iznos zbroj prvih pet clanov' where kind = 'zadatak'`)
  expect(await count()).toBe(4)
  await srv(`update kb_sources set active = false where kind = 'zadatak'`)
  expect(await count()).toBe(0)
  await srv(`update kb_sources set id = 'mat:2025_ljeto_A:8', active = true where kind = 'zadatak'`)
  expect(await count()).toBe(4)
  await srv(`insert into kb_sources (id, kind, subject, title, body, content_hash, exam_key, question_id, question_key)
    values ('mat:2025_ljeto_A:8', 'zadatak', 'mat', 'Z', 'B', $1, '2025_ljeto_A', '8', 'kolik iznos zbroj prvih sest')
    on conflict (id) do update set question_key = excluded.question_key`, [H1])
  expect(await count()).toBe(3)
  await task()
  const weight = async () => (await rows(`select question_weight as w from kb_sources where id = 'mat:2025_ljeto_A:7'`))[0].w
  const own = await weight()
  await source({ id: 'mat:2024_ljeto_A:7', kind: 'zadatak', exam_key: '2024_ljeto_A', question_id: '7', question_key: `${KLJUC} brojev` })
  expect(await weight()).toBeLessThan(own)
  // Brisati smije samo vlasnik baze.
  await rows(`delete from kb_sources where id = 'mat:2024_ljeto_A:7'`)
  expect(await weight()).toBe(own)
})

it('u vježbi se otključava samo odgovoreni zadatak', async () => {
  await task()
  await attempt({ exam_mode: false, question_results: { 7: false }, unanswered: JSON.stringify(['7']) })
  expect((await getTask()).status).toBe('zakljucan')
  await attempt({ exam_mode: false, question_results: { 7: false } })
  expect((await getTask()).status).toBe('otkljucan')
  expect((await getTask(IVO)).status).toBe('zakljucan')
})

it.each([
  ['provjera se ne slaže', { agrees: false }],
  ['isti model piše i provjerava', { checker: 'haiku' }],
  ['račun nije potvrđen', { calc: 'nepotvrden' }],
  ['nema izvora', { sources: {} }],
  ['izvor se promijenio od provjere', { sources: { 'skripta:mat:nizovi': H2 } }],
  ['opći odgovor nastaje iz ispitnog zadatka', { sources: { 'mat:2025_ljeto_A:7': H1 } }],
  ['jedan izvor ne postoji', { sources: { 'skripta:mat:nizovi': H1, izmisljen: H1 } }],
])('ne objavljuje kad %s', async (_name, over) => {
  await source()
  await task()
  expect(await save(over)).toBe('odbijeno')
  expect(await answer()).toBeUndefined()
})

it('novi odgovor zamjenjuje stari, a odbijen ga ne dira', async () => {
  await source()
  await save()
  expect(await save({ answer: 'Bolje.' })).toBe('objavljeno')
  await save({ answer: 'Krivo.', agrees: false })
  expect((await answer()).answer).toBe('Bolje.')
})

it('promjena ili gašenje izvora povlači odgovor', async () => {
  await source()
  await save()
  await srv(`update kb_sources set title = 'Nizovi i redovi'`)
  expect(await answer()).toBeDefined()
  await srv('update kb_sources set body = $1, content_hash = $2', ['Novo gradivo.', H2])
  expect(await answer()).toBeUndefined()
  await save({ sources: { 'skripta:mat:nizovi': H2 } })
  await srv('update kb_sources set active = false')
  expect(await answer()).toBeUndefined()
  expect(await search()).toEqual([])
})

it('treća prijava različitog učenika skriva odgovor, a administrator ga povlači odmah', async () => {
  await source()
  await save()
  const { answer_id } = await answer()
  const report = (user) => srv('select kb_report_answer($1, $2) as ok', [user, answer_id])
  for (const user of [ANA, ANA, ANA, IVO]) await report(user)
  expect(await answer()).toBeDefined()
  await report(EVA)
  expect(await answer()).toBeUndefined()
  expect((await report(EVA))[0].ok).toBe(false)

  await save()
  expect((await srv('select kb_withdraw_answer($1) as ok', [(await answer()).answer_id]))[0].ok).toBe(true)
  expect(await answer()).toBeUndefined()
})

it('pretraga ne ovisi o kvačicama i poštuje predmet', async () => {
  await source()
  expect(await search('aritmetick:*')).toEqual(['skripta:mat:nizovi'])
  expect(await search('aritmetick:*', 'fiz')).toEqual([])
  expect(await search('aritmetick:*', null)).toEqual(['skripta:mat:nizovi'])
})
