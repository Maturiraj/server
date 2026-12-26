-- Prava koja aplikacija ne koristi. Migracija se može ponoviti, a tablice, pogledi i
-- funkcije kojih u bazi nema se preskaču.
--
-- Redak profila stvara okidač pri registraciji (handle_new_user), a briše se s računom.
-- Korisniku ostaju čitanje i izmjena polja koja dopušta
-- 20260715010000_profile_entitlement_guard.sql.
begin;

-- Oduzima i ista prava po stupcima.
revoke insert, delete, truncate, references, trigger on table public.profiles from public, anon, authenticated;

do $$
declare
  v_name text;
  v_function regprocedure;
begin
  foreach v_name in array array['user_subscriptions', 'content_import_jobs'] loop
    if to_regclass('public.' || v_name) is not null then
      execute format('alter table public.%I enable row level security', v_name);
    end if;
  end loop;

  -- Čita ih i piše samo poslužitelj.
  foreach v_name in array array['user_subscriptions', 'content_import_jobs',
    'active_subscriptions', 'conversion_rates', 'event_stats_daily', 'funnel_prijemni'] loop
    if to_regclass('public.' || v_name) is not null then
      execute format('revoke all on public.%I from public, anon, authenticated', v_name);
    end if;
  end loop;

  -- Po nazivu, jer se parametri mogu razlikovati.
  for v_function in
    select p.oid::regprocedure from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
      and p.proname in ('create_user_notification', 'anonymize_user_analytics', 'check_and_increment_ai_usage', 'start_pro_trial')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', v_function);
    if v_function::text !~ 'start_pro_trial' then
      execute format('grant execute on function %s to service_role', v_function);
    end if;
  end loop;
end $$;

commit;
