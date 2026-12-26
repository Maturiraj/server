import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, expect, it } from 'vitest'

const ANA = '00000000-0000-4000-8000-000000000001'
const LUKA = '00000000-0000-4000-8000-000000000002'
let db
const call = async (fn, user, hash) => {
  await db.exec('set role service_role')
  try { return (await db.query(`select public.${fn}($1, $2) r`, [user, hash])).rows[0].r } finally { await db.exec('reset role') }
}
const issue = (hash, user = ANA) => call('issue_account_deletion_code', user, hash)
const use = (hash, user = ANA) => call('use_account_deletion_code', user, hash)
const pass = interval => db.exec(`update account_deletion_codes set sent_at = sent_at - interval '${interval}', expires_at = expires_at - interval '${interval}', window_start = window_start - interval '${interval}'`)

beforeEach(async () => {
  db = new PGlite()
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key); insert into auth.users values ('${ANA}'), ('${LUKA}');`)
  await db.exec(readFileSync('supabase/migrations/20261226070000_account_deletion_code.sql', 'utf8'))
})
afterEach(() => db.close())

it('kod vrijedi jednom i samo za svoj račun', async () => {
  expect(await use('a')).toBe('invalid')
  expect(await issue('a')).toBe(true)
  expect(await use('a', LUKA)).toBe('invalid')
  expect([await use('a'), await use('a')]).toEqual(['ok', 'invalid'])
})
it('nakon pet pogrešaka ne vrijedi ni točan kod', async () => {
  await issue('a')
  const tries = []
  for (let n = 0; n < 5; n++) tries.push(await use('x'))
  expect(tries).toEqual(['wrong', 'wrong', 'wrong', 'wrong', 'invalid'])
  expect(await use('a')).toBe('invalid')
})
it('istječe nakon 10 minuta, a novi kod poništava stari', async () => {
  await issue('a')
  await pass('10 minutes')
  expect(await use('a')).toBe('invalid')
  await issue('b')
  await pass('2 minutes')
  await issue('c')
  expect([await use('b'), await use('c')]).toEqual(['wrong', 'ok'])
})
it('šalje najviše jedan u minuti i pet u 24 sata', async () => {
  expect([await issue('a'), await issue('b')]).toEqual([true, false])
  expect(await use('a')).toBe('ok')
  for (let n = 2; n <= 5; n++) { await pass('2 minutes'); expect(await issue('n' + n)).toBe(true) }
  await pass('2 minutes')
  expect(await issue('n6')).toBe(false)
  await pass('1 day')
  expect(await issue('n7')).toBe(true)
})
it('tablicu ne čita nitko izravno, a funkcije zove samo poslužitelj', async () => {
  for (const role of ['anon', 'authenticated', 'service_role']) {
    await db.exec(`set role ${role}`)
    await expect(db.query('select 1 from account_deletion_codes')).rejects.toThrow(/permission denied/)
    if (role !== 'service_role') await expect(db.query(`select use_account_deletion_code('${ANA}', 'a')`)).rejects.toThrow(/permission denied/)
    await db.exec('reset role')
  }
})
