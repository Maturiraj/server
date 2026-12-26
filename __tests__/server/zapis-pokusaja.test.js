import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const dir = 'supabase/migrations/'
const THIS = '20261226115000_attempt_record.sql'
const ANA = '00000000-0000-4000-8000-000000000001'
const MAMA = '00000000-0000-4000-8000-000000000002'
const STARI = '00000000-0000-4000-8000-000000000003'

let db
const rows = async (q, p) => (await db.query(q, p)).rows
const as = async (role, q, p, uid = ANA) => {
  await db.exec(`savepoint s; set test.uid = '${uid}'; set role ${role}`)
  try {
    const result = await rows(q, p)
    await db.exec('reset role')
    return result
  } catch (error) {
    await db.exec('rollback to s')
    throw error
  }
}
let n = 0
const add = (over = {}, role = 'authenticated') => {
  const r = { user_id: ANA, subject: 'mat', exam_key: '2025_ljeto_A', pct: 50, correct: 5, total: 10, attempt_id: `pokusaj-${++n}`, ...over }
  const keys = Object.keys(r)
  return as(role, `insert into sim_progress (${keys}) values (${keys.map((_, i) => `$${i + 1}`)}) returning id`, Object.values(r))
}
const zbroj = async (predmet = 'matematika', uid = ANA) => (await rows('select * from user_predmet_progress where user_id = $1 and predmet = $2', [uid, predmet]))[0]

beforeAll(async () => {
  db = new PGlite()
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
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    if (file === THIS) await db.exec(`insert into auth.users (id, email) values ('${STARI}', 's@x.hr');
      insert into sim_progress (user_id, subject, exam_key, pct, correct, total) values ('${STARI}', 'hrv', 'k', 80, 8, 10), ('${STARI}', 'hrv', 'k', 70, 7, 10), ('${STARI}', 'nepoznat', 'k', 1, 0, 0)`)
    await db.exec(readFileSync(dir + file, 'utf8'))
  }
  await db.exec(`insert into auth.users (id, email) values ('${ANA}', 'ana@x.hr'), ('${MAMA}', 'mama@x.hr');
    insert into parent_children (parent_id, child_id, child_email, status, linked_at, consent_version, consent_decided_at) values ('${MAMA}', '${ANA}', 'ana@x.hr', 'linked', now(), 'v2', now())`)
}, 60_000)
beforeEach(() => db.exec('begin'))
afterEach(() => db.exec('rollback'))
afterAll(() => db.close())

describe('zapis pokušaja', () => {
  it('stari upis bez novih stupaca radi i broji se kao ispit', async () => {
    await add({ attempt_id: null })
    expect(await rows('select source, verified, manual_pending, question_results from sim_progress where user_id = $1', [ANA]))
      .toEqual([{ source: 'ispit', verified: false, manual_pending: false, question_results: null }])
  })
  it('prima stupce koje ruta za ocjenjivanje već šalje', async () => {
    await add({ result_version: 2, score_pct: 66.667, earned_points: 20.5, max_points: 30, manual_pending: true, unanswered: '["q1"]', flagged: '[]' })
  })
  it('isti pokušaj upisuje se jednom', async () => {
    await add({ attempt_id: 'isti' })
    await expect(add({ attempt_id: 'isti' })).rejects.toThrow(/sim_progress_user_attempt_uidx/)
    expect((await zbroj()).simulator_attempts_count).toBe(1)
  })
  it.each([
    [{ source: 'skripta', exam_mode: false, attempt_id: null }, /source_valid/], [{ source: 'igra', exam_mode: true }, /source_valid/],
    [{ source: 'drugo' }, /source_check/], [{ earned_points: 5, max_points: 4 }, /points_valid/], [{ earned_points: -1, max_points: 4 }, /points_valid/],
    [{ question_results: '{"q1":"moj odgovor"}' }, /question_results_valid/], [{ question_results: '{"moj odgovor":true}' }, /question_results_valid/],
    [{ question_results: '[true]' }, /question_results_valid/], [{ question_results: '{"q1":{"a":1}}' }, /question_results_valid/], [{ question_results: '{"q1":1}' }, /question_results_valid/],
  ])('odbija %j', async (over, error) => { await expect(add(over)).rejects.toThrow(error) })
  it('ishod po zadatku: točno, netočno ili ručno', async () => {
    await add({ question_results: '{"q1":true,"q2":false,"35,1":null}' })
    await add({ question_results: '{}' })
  })
})

describe('potvrda poslužitelja', () => {
  it('korisnik je ne može upisati ni naknadno postaviti, a poslužitelj može', async () => {
    await expect(add({ verified: true })).rejects.toThrow(/row-level security/)
    const [{ id }] = await add()
    await expect(as('authenticated', 'update sim_progress set verified = true where id = $1', [id])).rejects.toThrow(/permission denied/)
    await expect(as('authenticated', 'delete from sim_progress where id = $1', [id])).rejects.toThrow(/permission denied/)
    await expect(as('authenticated', `insert into sim_progress (id, user_id, exam_key, pct, verified) values ($1, '${ANA}', 'k', 1, true) on conflict (id) do update set verified = true`, [id])).rejects.toThrow()
    await add({ verified: true }, 'service_role')
    expect(await rows('select verified, count(*)::int n from sim_progress where user_id = $1 group by 1 order by 1', [ANA])).toEqual([{ verified: false, n: 1 }, { verified: true, n: 1 }])
  })
  it('potvrđeni zapis zamjenjuje raniji nepotvrđeni, a obrnuto ne', async () => {
    await add({ attempt_id: 'isti', pct: 100 })
    await add({ attempt_id: 'isti', pct: 20, verified: true }, 'service_role')
    await expect(add({ attempt_id: 'isti', pct: 100 })).rejects.toThrow(/attempt_uidx/)
    await expect(add({ attempt_id: 'isti', pct: 100, verified: true }, 'service_role')).rejects.toThrow(/attempt_uidx/)
    expect(await rows('select pct, verified from sim_progress where user_id = $1', [ANA])).toEqual([{ pct: 20, verified: true }])
    expect(await zbroj()).toMatchObject({ simulator_attempts_count: 1, simulator_best_score: '20.00' })
  })
  it('zamjena pokušaja drugog predmeta osvježava i njegov zbroj', async () => {
    await add({ attempt_id: 'isti', subject: 'hrv', pct: 100 })
    await add({ attempt_id: 'isti', subject: 'mat', pct: 10, verified: true }, 'service_role')
    expect([(await zbroj('hrvatski')).simulator_attempts_count, (await zbroj()).simulator_attempts_count]).toEqual([0, 1])
  })
  it('vrijeme pokušaja ne bira korisnik', async () => {
    await add({ created_at: '2999-01-01' })
    await as('authenticated', `insert into discere_answer_events (user_id, subject, is_correct, created_at) values ('${ANA}', 'mat', true, '2999-01-01')`)
    expect((await rows('select last_activity_at <= now() ok from user_predmet_progress where user_id = $1', [ANA]))).toEqual([{ ok: true }])
    expect(await rows('select created_at <= now() ok from sim_progress where user_id = $1', [ANA])).toEqual([{ ok: true }])
  })
  it('učenik ne može prepraviti zbroj', async () => {
    await add()
    for (const q of ['update user_predmet_progress set simulator_best_score = 100', 'delete from user_predmet_progress', `insert into user_predmet_progress (user_id, predmet) values ('${ANA}', 'x')`]) {
      await expect(as('authenticated', q)).rejects.toThrow(/permission denied/)
    }
  })
  it('kvar zbroja ne ruši upis pokušaja', async () => {
    await db.exec(`create or replace function public.refresh_predmet_progress(p_user uuid, p_predmet text) returns void language plpgsql as $f$ begin raise exception 'kvar'; end $f$`)
    await add()
    await as('authenticated', `insert into discere_answer_events (user_id, subject, is_correct) values ('${ANA}', 'mat', true)`)
    expect(await zbroj()).toBeUndefined()
    expect(await rows('select 1 as ok from sim_progress where user_id = $1', [ANA])).toHaveLength(1)
  })
  it('jedan pokušaj simulatora osvježava najviše 12 predmeta', async () => {
    const breakdown = JSON.stringify(Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`p${i}`, { pct: 1 }])))
    await db.query(`insert into simulator_attempts (user_id, predmeti, question_count, time_limit_s, question_ids, breakdown) values ('${ANA}', '{m}', 1, 1, '{q}', $1)`, [breakdown])
    await as('authenticated', `update simulator_attempts set status = 'completed'`)
    expect(await rows('select count(*)::int n from user_predmet_progress where user_id = $1', [ANA])).toEqual([{ n: 12 }])
  })
  it('zbroj koji ne stigne u roku ne ruši upis', async () => {
    await db.exec(`create or replace function public.refresh_predmet_progress(p_user uuid, p_predmet text) returns void language plpgsql as $f$ begin raise query_canceled; end $f$`)
    await add()
    expect(await rows('select 1 as ok from sim_progress where user_id = $1', [ANA])).toHaveLength(1)
  })
  it('više pokušaja u jednoj naredbi', async () => {
    await as('service_role', `insert into sim_progress (user_id, subject, exam_key, pct) select '${ANA}', s, 'k', 50 from unnest(array['mat', 'hrv', 'mat', 'nepoznat']) s`)
    expect([(await zbroj()).simulator_attempts_count, (await zbroj('hrvatski')).simulator_attempts_count]).toEqual([2, 1])
  })
  it('tuđi pokušaj se ne može upisati ni pročitati', async () => {
    await expect(add({ user_id: MAMA })).rejects.toThrow(/row-level security/)
    await add()
    expect(await as('authenticated', 'select id from sim_progress', [], MAMA)).toEqual([])
  })
})

describe('zbroj po predmetu', () => {
  it('ispiti pune simulator, a vježbe, skripte i igra vježbe', async () => {
    await add({ pct: 80, created_at: '2026-12-01' }, 'service_role')
    await add({ pct: 60, created_at: '2026-12-02' }, 'service_role')
    await add({ exam_mode: false, correct: 3, total: 4 })
    await add({ exam_mode: false, source: 'skripta', exam_key: 'skripta:p07', correct: 1, total: 4 })
    await add({ exam_mode: false, source: 'igra', exam_key: 'igra:quick_review', correct: 2, total: 2 })
    expect(await zbroj()).toMatchObject({ simulator_attempts_count: 2, simulator_best_score: '80.00', simulator_last_score: '60.00', vjezbe_total_attempts: 10, vjezbe_correct: 6, vjezbe_accuracy: '60.00' })
  })
  it('bez vježbi nema postotka vježbi', async () => {
    await add()
    expect(await zbroj()).toMatchObject({ vjezbe_total_attempts: 0, vjezbe_accuracy: null })
  })
  it('slabe teme skupljaju se kroz pokušaje, iz broja zadataka', async () => {
    const teme = t => ({ topic_breakdown: JSON.stringify(t) })
    await add(teme({ alg: { correct: 1, total: 3, earned: 2, points: 9 }, geo: { correct: 3, total: 3 }, rijetka: { correct: 0, total: 1 } }))
    expect((await zbroj()).weak_topics).toEqual([])
    await add(teme({ alg: { correct: 1, total: 3 }, geo: { correct: 2, total: 3 }, kriva: { correct: 'x', total: 9 }, nula: { correct: 0, total: 0 }, prazna: null }))
    // Esej koji još nitko nije ocijenio nije slaba tema.
    await add({ ...teme({ esej: { earned: 0, possible: 20 } }), manual_pending: true })
    expect((await zbroj()).weak_topics).toEqual([{ topic: 'alg', correct: 2, attempts: 6, accuracy: 33.3 }, { topic: 'geo', correct: 5, attempts: 6, accuracy: 83.3 }])
  })
  it('stari izvori idu u isti zbroj', async () => {
    for (let i = 0; i < 6; i++) await as('authenticated', `insert into discere_answer_events (user_id, subject, topic, is_correct) values ('${ANA}', 'mat-a', 'alg', $1)`, [i > 3])
    const [{ id }] = await rows(`insert into simulator_attempts (user_id, predmeti, question_count, time_limit_s, question_ids, breakdown) values ('${ANA}', '{m}', 1, 1, '{q}', '{"matematika":{"pct":70}}') returning id`)
    await db.query(`update simulator_attempts set status = 'completed' where id = $1`, [id])
    await add({ pct: 40 })
    expect(await zbroj()).toMatchObject({ vjezbe_total_attempts: 6, vjezbe_correct: 2, simulator_attempts_count: 2, simulator_best_score: '70.00', weak_topics: [{ topic: 'alg', attempts: 6 }] })
  })
  it('napredak kroz skripte ostaje netaknut', async () => {
    await as('authenticated', `insert into chapter_progress (user_id, subject, chapter, progress_pct) values ('${ANA}', 'mat-a', 'p01', 90)`)
    await add()
    expect(await zbroj()).toMatchObject({ skripte_viewed_chapters: 1, skripte_mastered_chapters: 1, simulator_attempts_count: 1 })
  })
  it('besmisleni brojevi i nepoznat predmet ne ruše upis', async () => {
    await add({ exam_mode: false, correct: 2147483647, total: 2147483647 })
    await add({ exam_mode: false, correct: 99, total: -5 })
    await add({ exam_mode: false, correct: 2147483647, total: 2147483647, topic_breakdown: '[1]' })
    await add({ subject: 'nepoznat' })
    expect(await zbroj()).toMatchObject({ vjezbe_total_attempts: 2147483647, vjezbe_accuracy: '100.00' })
    expect(await rows('select count(*)::int n from sim_progress where user_id = $1', [ANA])).toEqual([{ n: 4 }])
  })
  it('postojeći pokušaji su preračunati u migraciji', async () => {
    expect(await zbroj('hrvatski', STARI)).toMatchObject({ simulator_attempts_count: 2, simulator_best_score: '80.00' })
  })
})

describe('službeni rezultat', () => {
  const KLJUC = 'exam:eng:2025_ljeto_A'
  const stari = (dan, over = {}) => add({ subject: 'eng', pct: 90, answers: '{"q1":"b"}', attempt_id: null, created_at: `2026-0${dan}-01`, ...over }, 'service_role').then(r => r[0].id)
  const potvrdi = (id, over = {}, role = 'service_role') => {
    const r = { pct: 40, correct: 4, total: 10, grade: '2', teme: '{"gram":{"correct":4,"total":10}}', ishodi: '{"q1":false}', ...over }
    return as(role, 'select public.confirm_legacy_attempt($1, $2, $3, $4, $5, $6, $7) r', [id, r.pct, r.correct, r.total, r.grade, r.teme, r.ishodi]).then(x => x[0].r)
  }
  const zapis = async id => (await rows('select pct, verified, attempt_id, exam_mode, answers, question_results, created_at::date::text dan from sim_progress where id = $1', [id]))[0]

  it('jedan potvrđeni ispit po učeniku i ispitu, a ponavljanje je vježba', async () => {
    await add({ verified: true, attempt_id: 'a' }, 'service_role')
    await expect(add({ verified: true, attempt_id: 'b' }, 'service_role')).rejects.toThrow(/sim_progress_official_uidx/)
    await add({ verified: true, attempt_id: 'b', exam_mode: false }, 'service_role')
    await add({ verified: true, attempt_id: 'c', exam_key: 'drugi' }, 'service_role')
    await add({ attempt_id: 'd' }); await add({ attempt_id: 'e' })
  })
  it('potvrđuje stari ispit uz isti datum i osvježava zbroj', async () => {
    const id = await stari(1)
    expect(await potvrdi(id)).toBe('confirmed')
    expect(await zapis(id)).toEqual({ pct: 40, verified: true, attempt_id: KLJUC, exam_mode: true, answers: { q1: 'b' }, question_results: { q1: false }, dan: '2026-01-01' })
    expect(await zbroj('engleski')).toMatchObject({ simulator_best_score: '40.00', weak_topics: [{ topic: 'gram' }] })
  })
  it('ponovni poziv ništa ne mijenja', async () => {
    const id = await stari(1)
    await potvrdi(id)
    const prije = await zapis(id)
    expect(await potvrdi(id, { pct: 99 })).toBe('already_verified')
    expect(await zapis(id)).toEqual(prije)
  })
  it('potvrđuje samo prvi ispit s odgovorima, a ostale ne dira', async () => {
    const prazan = await stari(1, { answers: '{}' })
    const prvi = await stari(2)
    const drugi = await stari(3)
    const prije = [await zapis(prazan), await zapis(drugi)]
    expect(await potvrdi(prazan)).toBe('no_answers')
    expect(await potvrdi(drugi)).toBe('not_first')
    expect(await potvrdi(prvi)).toBe('confirmed')
    expect(await potvrdi(drugi)).toBe('official_exists')
    expect([await zapis(prazan), await zapis(drugi)]).toEqual(prije)
  })
  it('prazni odgovori se ne broje, a zapis mlađi od dana čeka', async () => {
    const prazni = []
    for (const answers of ['{"q1":null,"q2":" "}', '{"q1":[]}', '{"q1":[null,""],"q2":{"a":" "}}', '{}', '[null]', '"x"', '0']) prazni.push(await stari(1, { answers }))
    for (const id of prazni) expect(await potvrdi(id)).toBe('no_answers')
    expect(await potvrdi(await stari(2, { answers: '{"q1":[null,{"a":"b"}]}' }))).toBe('confirmed')
    expect(await potvrdi(await stari(2, { exam_key: 'jos', answers: '{"q1":false}' }))).toBe('confirmed')
    expect(await potvrdi(await stari(1, { exam_key: 'novi', created_at: new Date().toISOString() }))).toBe('too_recent')
  })
  it('potvrđeno ponavljanje zamjenjuje svoj svježi rezervni upis', async () => {
    await add({ attempt_id: 'ponovljen', pct: 99 })
    await add({ attempt_id: 'ponovljen', pct: 30, exam_mode: false, verified: true }, 'service_role')
    expect(await rows('select pct, exam_mode from sim_progress where user_id = $1', [ANA])).toEqual([{ pct: 30, exam_mode: false }])
  })
  it('u potvrđenom rezultatu ne ostaje ništa što je upisao preglednik', async () => {
    const id = await stari(1, { score_pct: 99, manual_pending: false, result_version: 1, unanswered: '["q9"]', earned_points: 9, max_points: 9 })
    await potvrdi(id, { ishodi: '{"q1":true,"esej":null}' })
    expect(await rows('select score_pct::int, manual_pending, result_version, unanswered, earned_points from sim_progress where id = $1', [id]))
      .toEqual([{ score_pct: 40, manual_pending: true, result_version: null, unanswered: [], earned_points: null }])
  })
  it('potvrđena vježba ne briše stari ispit s istim ključem', async () => {
    const id = await stari(1, { attempt_id: 'stari-kljuc' })
    await expect(add({ subject: 'eng', attempt_id: 'stari-kljuc', exam_mode: false, verified: true }, 'service_role')).rejects.toThrow(/attempt_uidx/)
    expect(await potvrdi(id)).toBe('confirmed')
  })
  it('odbija vježbu, drugi izvor, nepostojeći zapis, zauzet ključ i nepotpun rezultat', async () => {
    expect(await potvrdi(await stari(1, { exam_mode: false }))).toBe('not_exam')
    expect(await potvrdi(await stari(1, { source: 'prijemni', attempt_id: 'p' }))).toBe('not_exam')
    expect(await potvrdi(MAMA)).toBe('not_found')
    const id = await stari(1)
    await expect(potvrdi(id, { ishodi: null })).rejects.toThrow(/ATTEMPT_RESULT_REQUIRED/)
    await expect(potvrdi(id, { ishodi: '{"q1":"b"}' })).rejects.toThrow(/question_results_valid/)
    await add({ subject: 'eng', attempt_id: KLJUC, answers: '{"q1":"c"}' })
    // Učenikov noviji zapis pod službenim ključem se ne dira; skripta ga samo ispiše.
    expect(await potvrdi(id)).toBe('key_taken')
  })
  it('nakon potvrde ni rezervni upis ni nova potvrda ne mijenjaju prvi rezultat', async () => {
    const id = await stari(1)
    await potvrdi(id)
    await expect(add({ subject: 'eng', attempt_id: KLJUC })).rejects.toThrow(/attempt_uidx/)
    await expect(add({ subject: 'eng', attempt_id: KLJUC, verified: true }, 'service_role')).rejects.toThrow(/uidx/)
    expect((await zapis(id)).pct).toBe(40)
  })
  it.each(['anon', 'authenticated'])('%s je ne može pozvati', async role => {
    const id = await stari(1)
    await expect(potvrdi(id, {}, role)).rejects.toThrow(/permission denied/)
  })
})

describe('roditelji i brisanje', () => {
  it('roditelj izravno ne čita pokušaje, zbroj, teme ni odgovore iz simulatora', async () => {
    await add({ question_results: '{"q1":false}' })
    await db.exec(`insert into simulator_attempts (user_id, predmeti, question_count, time_limit_s, question_ids) values ('${ANA}', '{m}', 1, 1, '{q}')`)
    for (const t of ['sim_progress', 'user_predmet_progress', 'simulator_attempts']) {
      expect(await as('authenticated', `select 1 from ${t}`, [], MAMA), t).toEqual([])
      expect(await as('authenticated', `select 1 as ok from ${t}`), t).toEqual([{ ok: 1 }])
    }
    // Poslužitelj, koji provjerava privolu, i dalje čita postotke.
    expect(await as('service_role', 'select simulator_best_score from user_predmet_progress where user_id = $1', [ANA])).toHaveLength(1)
  })
  it('s računom nestaju i ishodi po zadatku i zbroj', async () => {
    await add({ question_results: '{"q1":false}' })
    await db.query('delete from auth.users where id = $1', [ANA])
    expect(await rows('select 1 from sim_progress where user_id = $1 union all select 1 from user_predmet_progress where user_id = $1', [ANA])).toEqual([])
  })
  it('nitko izravno ne pokreće preračun', async () => {
    for (const role of ['anon', 'authenticated', 'service_role']) await expect(as(role, `select public.refresh_predmet_progress('${ANA}', 'matematika')`)).rejects.toThrow(/permission denied/)
  })
})
