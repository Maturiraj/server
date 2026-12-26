-- Slike, zahtjevi, poruke i događaji: korisnik mijenja samo svoje. Smije se izvesti više puta.
begin;
-- Slike: izravna adresa i dalje radi, popis svih slika više ne.
drop policy if exists "avatars_public_read" on storage.objects;
drop policy if exists "avatars_owner_select" on storage.objects;
create policy "avatars_owner_select" on storage.objects for select to authenticated
  using (bucket_id = 'avatars' and owner_id = auth.uid()::text);
drop policy if exists "avatars_owner_update" on storage.objects;
create policy "avatars_owner_update" on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and owner_id = auth.uid()::text)
  with check (bucket_id = 'avatars' and owner_id = auth.uid()::text
    and (storage.foldername(name))[1] = auth.uid()::text);

-- Zahtjev za izvoz ili brisanje: korisnik ga samo podnosi, status mijenja poslužitelj.
revoke insert, update, delete, truncate on public.account_requests from public, anon, authenticated;
grant insert (user_id, request_type) on public.account_requests to authenticated;

-- Poruka smije ući samo u vlastiti razgovor.
drop policy if exists ai_messages_owner on public.ai_messages;
create policy ai_messages_owner on public.ai_messages for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and exists (
    select 1 from public.ai_conversations c where c.id = conversation_id and c.user_id = auth.uid()));

-- Događaj pod tuđim imenom; politika events_insert_own ostaje.
drop policy if exists "insert_own" on public.prijemni_events;

commit;
