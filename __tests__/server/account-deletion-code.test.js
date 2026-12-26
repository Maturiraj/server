import { readFileSync } from 'node:fs'
import { novaBaza } from './nova-baza.mjs'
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
  db = await novaBaza()
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key, email text, last_sign_in_at timestamptz); insert into auth.users values ('${ANA}', 'ana@x.hr'), ('${LUKA}', null);`)
  await db.exec(readFileSync('supabase/migrations/20261226070000_account_deletion_code.sql', 'utf8'))
})
afterEach(() => db.close())

it('kod vrijedi jednom i samo za svoj račun', async () => {
  expect(await use('a')).toBe('invalid')
  expect(await issue('a')).toBe('send')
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
  expect([await issue('a'), await issue('b')]).toEqual(['send', 'limited'])
  expect(await use('a')).toBe('ok')
  for (let n = 2; n <= 5; n++) { await pass('2 minutes'); expect(await issue('n' + n)).toBe('send') }
  await pass('2 minutes')
  expect(await issue('n6')).toBe('limited')
  await pass('1 day')
  expect(await issue('n7')).toBe('send')
})
it('promjena emaila poništava kod i odgađa novi 24 sata', async () => {
  await issue('a')
  await db.exec(`update auth.users set email = 'ANA@x.hr', last_sign_in_at = now() where id = '${ANA}'`)
  await db.exec(`update auth.users set email = 'luka@x.hr' where id = '${LUKA}'`)
  expect(await issue('l', LUKA)).toBe('send')
  await db.exec(`update auth.users set email = 'netko@x.hr' where id = '${ANA}'`)
  expect(await use('a')).toBe('invalid')
  await pass('2 hours')
  expect(await issue('b')).toBe('email_changed')
  await db.exec(`update account_deletion_codes set email_changed_at = now() - interval '25 hours'`)
  expect([await issue('b'), await use('b')]).toEqual(['send', 'ok'])
})
it('promjena emaila bilježi se i bez ranijeg koda', async () => {
  await db.exec(`update auth.users set email = 'netko@x.hr' where id = '${ANA}'`)
  expect(await issue('a')).toBe('email_changed')
  await db.exec(`update account_deletion_codes set email_changed_at = now() - interval '25 hours'`)
  expect(await issue('a')).toBe('send')
})
it('tablicu ne čita nitko izravno, a funkcije zove samo poslužitelj', async () => {
  for (const role of ['anon', 'authenticated', 'service_role']) {
    await db.exec(`set role ${role}`)
    await expect(db.query('select 1 from account_deletion_codes')).rejects.toThrow(/permission denied/)
    if (role !== 'service_role') await expect(db.query(`select use_account_deletion_code('${ANA}', 'a')`)).rejects.toThrow(/permission denied/)
    await db.exec('reset role')
  }
})
