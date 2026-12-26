-- Funkcije evidencije AI potrošnje iz 20260922000000_ai_usage_ledger.sql koje na postojećoj
-- bazi nedostaju. Ondje gdje već postoje, sadržaj ostaje isti.
begin;

create or replace function public.ai_usage_mark_uncertain(p_request_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.ai_usage_reservations set state = 'uncertain'
  where request_id = p_request_id and state in ('reserved','uncertain');
  return found;
end $$;

create or replace function public.ai_usage_release(p_request_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v public.ai_usage_reservations%rowtype;
begin
  select * into v from public.ai_usage_reservations where request_id = p_request_id for update;
  if not found or v.state <> 'reserved' then return false; end if;
  update public.ai_usage_monthly set reserved_microusd = reserved_microusd - v.reserved_microusd
  where user_id = v.user_id and period = v.period;
  update public.ai_usage_reservations set state = 'released' where request_id = p_request_id;
  return true;
end $$;

create or replace function public.ai_usage_stats(p_user_id uuid, p_period date)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'usedMicroUsd', coalesce((select spent_microusd from public.ai_usage_monthly where user_id = p_user_id and period = p_period),0),
    'reservedMicroUsd', coalesce((select reserved_microusd from public.ai_usage_monthly where user_id = p_user_id and period = p_period),0),
    'uncertainCount', (select count(*) from public.ai_usage_reservations where user_id = p_user_id and period = p_period and state = 'uncertain'),
    'period', p_period,
    'messageCount', (select count(*) from public.ai_usage_reservations
      where user_id = p_user_id and period = p_period and feature = 'ai-profesor' and state <> 'released')
  )
$$;

create or replace function public.ai_usage_prune()
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.ai_usage_events where created_at < now() - interval '90 days';
  delete from public.ai_usage_reservations where state in ('completed','released') and created_at < now() - interval '90 days';
  delete from public.ai_usage_monthly where period < date_trunc('month', now() - interval '13 months')::date
    and not exists(select 1 from public.ai_usage_reservations r
      where r.user_id = ai_usage_monthly.user_id and r.period = ai_usage_monthly.period
        and r.state in ('reserved','uncertain'));
end $$;

revoke all on function public.ai_usage_mark_uncertain(uuid) from public, anon, authenticated;
revoke all on function public.ai_usage_release(uuid) from public, anon, authenticated;
revoke all on function public.ai_usage_stats(uuid,date) from public, anon, authenticated;
revoke all on function public.ai_usage_prune() from public, anon, authenticated;
grant execute on function public.ai_usage_mark_uncertain(uuid) to service_role;
grant execute on function public.ai_usage_release(uuid) to service_role;
grant execute on function public.ai_usage_stats(uuid,date) to service_role;
grant execute on function public.ai_usage_prune() to service_role;

commit;
