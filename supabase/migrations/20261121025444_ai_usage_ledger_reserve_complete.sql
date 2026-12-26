create function public.ai_usage_reserve(
  p_user_id uuid, p_request_id uuid, p_feature text, p_model text,
  p_period date, p_budget_microusd bigint, p_reserved_microusd bigint, p_expires_at timestamptz,
  p_message_limit integer default null
) returns boolean language plpgsql security definer set search_path = '' as $$
declare v_spent bigint; v_reserved bigint;
begin
  if p_user_id is null or p_request_id is null or p_feature is null or p_model is null
     or p_period is null or p_budget_microusd is null or p_budget_microusd <= 0
     or p_reserved_microusd is null or p_reserved_microusd <= 0 or p_expires_at <= now()
     or (p_message_limit is not null and p_message_limit <= 0)
  then raise exception 'invalid usage reservation'; end if;
  insert into public.ai_usage_monthly(user_id, period) values (p_user_id, p_period)
  on conflict (user_id, period) do nothing;
  select spent_microusd, reserved_microusd into v_spent, v_reserved
  from public.ai_usage_monthly where user_id = p_user_id and period = p_period for update;
  if exists(select 1 from public.ai_usage_reservations where request_id = p_request_id)
     or v_spent + v_reserved + p_reserved_microusd > p_budget_microusd
     or (p_message_limit is not null and p_feature = 'ai-profesor' and
       (select count(*) from public.ai_usage_reservations where user_id = p_user_id
          and period = p_period and feature = 'ai-profesor' and state <> 'released') >= p_message_limit)
  then return false; end if;
  insert into public.ai_usage_reservations(request_id,user_id,period,feature,model,reserved_microusd,expires_at)
  values (p_request_id,p_user_id,p_period,p_feature,p_model,p_reserved_microusd,p_expires_at);
  update public.ai_usage_monthly set reserved_microusd = reserved_microusd + p_reserved_microusd
  where user_id = p_user_id and period = p_period;
  return true;
end $$;

create function public.ai_usage_complete(
  p_request_id uuid, p_input_tokens integer, p_output_tokens integer,
  p_cache_read_tokens integer, p_cache_write_tokens integer,
  p_actual_microusd bigint, p_price_version text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare v public.ai_usage_reservations%rowtype;
begin
  if p_input_tokens is null or p_input_tokens < 0 or p_output_tokens is null or p_output_tokens < 0
    or p_cache_read_tokens is null or p_cache_read_tokens < 0
    or p_cache_write_tokens is null or p_cache_write_tokens < 0
    or p_actual_microusd is null or p_actual_microusd < 0 or nullif(p_price_version,'') is null
  then raise exception 'invalid usage completion'; end if;
  select * into v from public.ai_usage_reservations where request_id = p_request_id for update;
  if not found then return false; end if;
  if v.state = 'completed' then return true; end if;
  if v.state not in ('reserved','uncertain') then return false; end if;
  insert into public.ai_usage_events(request_id,user_id,period,feature,model,input_tokens,output_tokens,
      cache_read_tokens,cache_write_tokens,actual_microusd,price_version)
  values (v.request_id,v.user_id,v.period,v.feature,v.model,p_input_tokens,p_output_tokens,
      p_cache_read_tokens,p_cache_write_tokens,p_actual_microusd,p_price_version);
  update public.ai_usage_monthly set
    spent_microusd = spent_microusd + p_actual_microusd,
    reserved_microusd = reserved_microusd - v.reserved_microusd
  where user_id = v.user_id and period = v.period;
  update public.ai_usage_reservations set state = 'completed', actual_microusd = p_actual_microusd
  where request_id = p_request_id;
  return true;
end $$;

revoke all on function public.ai_usage_reserve(uuid,uuid,text,text,date,bigint,bigint,timestamptz,integer) from public, anon, authenticated;
revoke all on function public.ai_usage_complete(uuid,integer,integer,integer,integer,bigint,text) from public, anon, authenticated;
grant execute on function public.ai_usage_reserve(uuid,uuid,text,text,date,bigint,bigint,timestamptz,integer) to service_role;
grant execute on function public.ai_usage_complete(uuid,integer,integer,integer,integer,bigint,text) to service_role;
