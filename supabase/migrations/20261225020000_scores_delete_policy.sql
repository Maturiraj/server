-- Prijavljeni korisnik mora moći obrisati vlastite bodove (lib/prijemni/scores.js).
-- 20260718000000_fix_scores_rls.sql definira select/insert/update, ali ne i delete,
-- pa je RLS brisanje tiho sveo na nula redaka.
begin;

grant delete on table public.user_prijemni_scores to authenticated;

drop policy if exists "scores_delete_auth" on public.user_prijemni_scores;
create policy "scores_delete_auth" on public.user_prijemni_scores
  for delete to authenticated
  using (auth.uid() is not null and auth.uid() = user_id);

commit;
