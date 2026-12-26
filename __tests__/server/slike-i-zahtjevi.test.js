import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { as, migrated } from './baza-studija.mjs'

const M = '20261226210000_storage_and_requests_access.sql'
const ANA = '00000000-0000-4000-8000-000000000001'
const LUKA = '00000000-0000-4000-8000-000000000002'
const TUDI = '00000000-0000-4000-8000-0000000000b2'
const SVOJ = '00000000-0000-4000-8000-0000000000a1'
let db

beforeAll(async () => {
  db = await migrated(M)
  await db.exec(readFileSync(`supabase/migrations/${M}`, 'utf8')) // ponovljena primjena
  await db.exec(`grant usage on schema storage to anon, authenticated; grant all on storage.objects to anon, authenticated;
    insert into auth.users (id) values ('${ANA}'), ('${LUKA}');
    insert into storage.objects (bucket_id, name, owner_id) values ('avatars', '${ANA}/a.png', '${ANA}'), ('avatars', '${LUKA}/l.png', '${LUKA}');
    insert into ai_conversations (id, user_id, subject) values ('${SVOJ}', '${ANA}', 'bio'), ('${TUDI}', '${LUKA}', 'bio');
    set test.uid = '${ANA}'`)
}, 60_000)
afterAll(() => db?.close())

it('popis slika vidi samo vlasnik, i ne može ih seliti u tuđu mapu', async () => {
  expect(await as(db, 'anon', 'select name from storage.objects')).toEqual([])
  expect(await as(db, 'authenticated', 'select name from storage.objects')).toEqual([{ name: `${ANA}/a.png` }])
  await expect(as(db, 'authenticated', `update storage.objects set name = '${LUKA}/x.png'`)).rejects.toThrow(/row-level security/)
})

it('zahtjev se podnosi bez statusa', async () => {
  await expect(as(db, 'authenticated', `insert into account_requests (user_id, request_type, status) values ('${ANA}', 'export', 'completed')`)).rejects.toThrow(/permission denied/)
  await as(db, 'authenticated', `insert into account_requests (user_id, request_type) values ('${ANA}', 'export')`)
  await expect(as(db, 'authenticated', `update account_requests set status = 'completed'`)).rejects.toThrow(/permission denied/)
})

it('poruka i događaj idu samo pod svojim imenom', async () => {
  const poruka = razgovor => as(db, 'authenticated', `insert into ai_messages (conversation_id, user_id, role, content) values ('${razgovor}', '${ANA}', 'user', 'x')`)
  await poruka(SVOJ)
  await expect(poruka(TUDI)).rejects.toThrow(/row-level security/)
  await expect(as(db, 'authenticated', `insert into prijemni_events (user_id, event_type) values ('${LUKA}', 'x')`)).rejects.toThrow(/row-level security/)
})
