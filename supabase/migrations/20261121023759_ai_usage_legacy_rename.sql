do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'ai_usage_reservations'
      and column_name = 'idempotency_key'
  ) then
    alter table public.ai_usage_reservations rename to ai_usage_reservations_legacy;
    revoke all on public.ai_usage_reservations_legacy from anon, authenticated;
  end if;
end $$;

do $$
declare f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('reserve_ai_message', 'complete_ai_message', 'refund_ai_message')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;
