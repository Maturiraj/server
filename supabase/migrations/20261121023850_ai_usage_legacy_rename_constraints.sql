do $$
begin
  if exists (select 1 from pg_constraint where conname = 'ai_usage_reservations_pkey'
             and conrelid = 'public.ai_usage_reservations_legacy'::regclass) then
    alter table public.ai_usage_reservations_legacy
      rename constraint ai_usage_reservations_pkey to ai_usage_reservations_legacy_pkey;
  end if;
  if exists (select 1 from pg_constraint where conname = 'ai_usage_reservations_idempotency_key_key'
             and conrelid = 'public.ai_usage_reservations_legacy'::regclass) then
    alter table public.ai_usage_reservations_legacy
      rename constraint ai_usage_reservations_idempotency_key_key to ai_usage_reservations_legacy_idempotency_key_key;
  end if;
end $$;
