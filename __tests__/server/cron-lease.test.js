import { readFileSync } from 'node:fs'
import { novaBaza } from './nova-baza.mjs'
import { expect, it } from 'vitest'

const A = '00000000-0000-4000-8000-000000000001'
const B = '00000000-0000-4000-8000-000000000002'

it('zakup drži jedan niz, nastavak ga produljuje, istek i otpuštanje ga oslobađaju', async () => {
  const db = await novaBaza()
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create table ids (id uuid); insert into ids select gen_random_uuid() from generate_series(1, 1500);
      create function public.family_pro_user_ids() returns setof uuid language sql stable set search_path = public as 'select id from ids';`)
    await db.exec(readFileSync('supabase/migrations/20261226030000_cron_lease.sql', 'utf8'))
    await db.exec('set role service_role')
    const take = async (holder, seconds = 60) => (await db.query('select public.try_cron_lease($1, $2, $3) ok', ['posao', holder, seconds])).rows[0].ok
    expect([await take(A), await take(B), await take(A)]).toEqual([true, false, true])
    expect([await take(A, 0), await take(B)]).toEqual([true, true])
    const page = async after => (await db.query('select public.family_pro_user_ids_page($1, 5000) id', [after])).rows.map(r => r.id)
    const first = await page(null)
    expect(new Set([...first, ...await page(first.at(-1))]).size).toBe(1500)
    await expect(db.query('select 1 from public.cron_leases')).rejects.toThrow(/permission denied/)
    await db.exec('reset role; set role authenticated')
    await expect(take(B)).rejects.toThrow(/permission denied/)
  } finally { await db.close() }
})
