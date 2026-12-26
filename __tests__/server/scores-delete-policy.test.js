import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { novaBaza } from './nova-baza.mjs'
import { expect, it } from 'vitest'

const migration = readFileSync(
  resolve(process.cwd(), 'supabase/migrations/20261225020000_scores_delete_policy.sql'),
  'utf8'
)

const ME = '00000000-0000-0000-0000-000000000001'
const OTHER = '00000000-0000-0000-0000-000000000002'

it('korisnik briše samo vlastite bodove', async () => {
  const db = await novaBaza()
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth; grant usage on schema auth to anon, authenticated;
      create function auth.uid() returns uuid language sql stable
        as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
      create table public.user_prijemni_scores (id serial primary key, user_id uuid);
      alter table public.user_prijemni_scores enable row level security;
      grant select on public.user_prijemni_scores to anon, authenticated;
      create policy scores_select_auth on public.user_prijemni_scores for select using (auth.uid() = user_id);
      insert into public.user_prijemni_scores (user_id) values ('${ME}'), ('${OTHER}'), (null);
    `)
    const asUser = async (role, uid, sql) => {
      await db.exec(`set test.uid = '${uid}'; set role ${role}`)
      try { return await db.query(sql) } finally { await db.exec('reset role') }
    }
    await db.exec(migration)
    await db.exec(migration)

    await expect(asUser('anon', '', 'delete from public.user_prijemni_scores')).rejects.toThrow(/permission denied/)
    const removed = await asUser('authenticated', ME, 'delete from public.user_prijemni_scores returning user_id')
    expect(removed.rows).toEqual([{ user_id: ME }])
    const left = await db.query('select user_id from public.user_prijemni_scores order by id')
    expect(left.rows).toEqual([{ user_id: OTHER }, { user_id: null }])
  } finally {
    await db.close()
  }
})
