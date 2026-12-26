import { readFileSync } from 'node:fs'
import { novaBaza } from './nova-baza.mjs'
import { expect, it } from 'vitest'

const A = '00000000-0000-4000-8000-000000000001'
const B = '00000000-0000-4000-8000-000000000002'

it('veza profila i ciljeva vraća samo ciljeve tog profila, i samo poslužitelju', async () => {
  const db = await novaBaza()
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
      create table profiles (id uuid primary key);
      create table user_target_studiji (user_id uuid, studij_id text, active boolean);
      insert into profiles values ('${A}'), ('${B}');
      insert into user_target_studiji values ('${A}', 'x', true), ('${A}', 'y', false), ('${B}', 'z', true);`)
    const migration = readFileSync('supabase/migrations/20261226130000_profile_targets_relation.sql', 'utf8')
    await db.exec(migration)
    await db.exec(migration)
    const query = 'select p.id, t.studij_id from profiles p, lateral public.user_target_studiji(p) t order by 1, 2'
    await db.exec('set role service_role')
    expect((await db.query(query)).rows).toEqual([{ id: A, studij_id: 'x' }, { id: A, studij_id: 'y' }, { id: B, studij_id: 'z' }])
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`reset role; set role ${role}`)
      await expect(db.query(query)).rejects.toThrow(/permission denied/)
    }
  } finally { await db.close() }
})
