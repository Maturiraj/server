import { afterAll, beforeAll, expect, it } from 'vitest'
import { BEZ_PLANA, DIJETE, NA_CEKANJU, RODITELJ, STRANAC, baza, kao } from './baza-roditelja.mjs'

let db
beforeAll(async () => { db = await baza('20261226150000_parent_plan_summary.sql') }, 60_000)
afterAll(() => db?.close())

const sazetak = (uid, child = DIJETE, role) => kao(db, uid, 'select public.parent_child_plan_summary($1) s', [child], role).then(r => r[0].s)

it('povezani roditelj dobiva samo postojanje aktivnog plana i postotak', async () => {
  expect(await sazetak(RODITELJ)).toEqual({ has_plan: true, pct: 33 })
  expect(await sazetak(RODITELJ, BEZ_PLANA)).toEqual({ has_plan: false, pct: null })
})
it('plan bez tjedana nema postotak', async () => {
  await db.exec(`begin; insert into study_plans (user_id, is_active) values ('${BEZ_PLANA}', true)`)
  try { expect(await sazetak(RODITELJ, BEZ_PLANA)).toEqual({ has_plan: true, pct: null }) } finally { await db.exec('rollback') }
})
it('od dva aktivna plana vrijedi noviji, kao i na učenikovoj ploči', async () => {
  await db.exec(`begin; insert into study_plans (user_id, is_active, created_at) values ('${DIJETE}', true, now() + interval '1 minute')`)
  try { expect(await sazetak(RODITELJ)).toEqual({ has_plan: true, pct: null }) } finally { await db.exec('rollback') }
})
it('bez potvrđene veze nema sažetka', async () => {
  for (const uid of [STRANAC, NA_CEKANJU, DIJETE, null]) await expect(sazetak(uid), String(uid)).rejects.toThrow('PARENT_LINK_REQUIRED')
  await expect(sazetak(RODITELJ, STRANAC)).rejects.toThrow('PARENT_LINK_REQUIRED')
  await expect(sazetak(RODITELJ, null)).rejects.toThrow('PARENT_LINK_REQUIRED')
  for (const role of ['anon', 'service_role']) await expect(sazetak(RODITELJ, DIJETE, role)).rejects.toThrow(/permission denied/)
})
it('raskid veze odmah prekida pristup', async () => {
  await db.exec(`delete from parent_children where child_id = '${DIJETE}'`)
  await expect(sazetak(RODITELJ)).rejects.toThrow('PARENT_LINK_REQUIRED')
})
