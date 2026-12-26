import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DIJETE, NA_CEKANJU, RODITELJ, STRANAC, baza, kao } from './baza-roditelja.mjs'

const TABLICE = ['activity_events', 'checklist_progress', 'study_plans', 'plan_weeks', 'user_predmet_progress', 'user_target_studiji', 'simulator_attempts']
const broj = async (uid, table, role) => (await kao(db, uid, `select count(*)::int n from ${table}`, [], role))[0].n
let db
const prije = {}
beforeAll(async () => {
  db = await baza('20261226150000_parent_plan_summary.sql')
  for (const t of TABLICE) prije[t] = await broj(DIJETE, t)
  const migration = readFileSync('supabase/migrations/20261231030000_parent_reads_summary.sql', 'utf8')
  await db.exec(migration)
  await db.exec(migration)
}, 60_000)
afterAll(() => db?.close())

describe.each(TABLICE)('%s', table => {
  it('učenik čita svoje kao prije', async () => {
    expect(prije[table]).toBeGreaterThan(0)
    expect(await broj(DIJETE, table)).toBe(prije[table])
  })
  it('nitko drugi ne čita retke učenika', async () => {
    for (const uid of [RODITELJ, NA_CEKANJU, STRANAC]) expect(await broj(uid, table), uid).toBe(0)
    expect(await broj(null, table, 'anon')).toBe(0)
  })
})
it('nijedna politika čitanja ne ovisi o vezi roditelja, osim nad samom vezom', async () => {
  const { rows } = await db.query(`select distinct tablename::text t from pg_policies where schemaname = 'public' and (qual || coalesce(with_check, '')) ~ 'parent_children'`)
  expect(rows.map(r => r.t).filter(t => t !== 'parent_children')).toEqual([])
})
it('povezani roditelj i dalje vidi svoju vezu i sažetak plana', async () => {
  expect(await kao(db, RODITELJ, 'select child_id from parent_children where child_id = $1', [DIJETE])).toEqual([{ child_id: DIJETE }])
  expect(await kao(db, RODITELJ, 'select public.parent_child_plan_summary($1) s', [DIJETE])).toEqual([{ s: { has_plan: true, pct: 33 } }])
})
