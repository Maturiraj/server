create extension if not exists pgcrypto;
create table if not exists public.ai_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  subject text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);
create table if not exists public.ai_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.ai_conversations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null check (char_length(content) between 1 and 12000),
  source_ids jsonb not null default '[]'::jsonb,
  model text,
  input_tokens integer,
  output_tokens integer,
  created_at timestamptz not null default now()
);
create table if not exists public.ai_usage_periods (
  user_id uuid not null references auth.users(id) on delete cascade,
  period_start date not null,
  message_count integer not null default 0 check (message_count >= 0),
  daily_message_count integer not null default 0 check (daily_message_count >= 0),
  daily_period_start date not null default current_date,
  reserved_count integer not null default 0 check (reserved_count >= 0),
  completed_count integer not null default 0 check (completed_count >= 0),
  failed_count integer not null default 0 check (failed_count >= 0),
  estimated_cost_usd numeric(12,6) not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, period_start)
);
create table if not exists public.ai_usage_reservations (
  id uuid primary key default gen_random_uuid(),
  idempotency_key text not null unique,
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null check (endpoint in ('tutor', 'explanation')),
  status text not null default 'reserved' check (status in ('reserved', 'completed', 'refunded', 'failed')),
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
alter table public.ai_conversations enable row level security;
alter table public.ai_messages enable row level security;
alter table public.ai_usage_periods enable row level security;
alter table public.ai_usage_reservations enable row level security;
drop policy if exists ai_conversations_owner on public.ai_conversations;
create policy ai_conversations_owner on public.ai_conversations
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists ai_messages_owner on public.ai_messages;
create policy ai_messages_owner on public.ai_messages
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists ai_usage_periods_owner on public.ai_usage_periods;
create policy ai_usage_periods_owner on public.ai_usage_periods
  for select using (user_id = auth.uid());
create or replace function public.get_ai_usage_stats(p_user_id uuid default auth.uid())
returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.ai_usage_periods; today date := current_date; month_start date := date_trunc('month', today)::date;
begin
  if p_user_id is distinct from auth.uid() then raise exception 'forbidden'; end if;
  insert into public.ai_usage_periods(user_id, period_start)
  values (p_user_id, month_start) on conflict do nothing;
  select * into r from public.ai_usage_periods where user_id = p_user_id and period_start = month_start;
  if r.daily_period_start <> today then
    r.daily_message_count := 0;
  end if;
  return jsonb_build_object(
    'message_count', r.message_count, 'daily_message_count', r.daily_message_count,
    'monthly_limit', 150, 'daily_limit', 20, 'limit', 150,
    'cost_usd', r.estimated_cost_usd, 'resets_at', (month_start + interval '1 month')::date
  );
end $$;
create or replace function public.reserve_ai_message(
  p_idempotency_key text, p_endpoint text default 'tutor'
) returns jsonb language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); today date := current_date; month_start date := date_trunc('month', today)::date;
declare r public.ai_usage_periods; existing public.ai_usage_reservations;
begin
  if uid is null then return jsonb_build_object('allowed', false, 'reason', 'unauthenticated'); end if;
  select * into existing from public.ai_usage_reservations where idempotency_key = p_idempotency_key;
  if existing.id is not null then return jsonb_build_object('allowed', false, 'reason', 'idempotent', 'reservation_id', existing.id, 'status', existing.status); end if;
  insert into public.ai_usage_periods(user_id, period_start) values(uid, month_start) on conflict do nothing;
  select * into r from public.ai_usage_periods where user_id = uid and period_start = month_start for update;
  if r.daily_period_start <> today then
    update public.ai_usage_periods set daily_period_start = today, daily_message_count = 0 where user_id = uid and period_start = month_start;
    r.daily_message_count := 0;
  end if;
  if r.message_count + r.reserved_count >= 150 then return jsonb_build_object('allowed', false, 'reason', 'message_limit', 'limit', 150); end if;
  if r.daily_message_count >= 20 then return jsonb_build_object('allowed', false, 'reason', 'daily_limit', 'limit', 20); end if;
  insert into public.ai_usage_reservations(idempotency_key, user_id, endpoint) values(p_idempotency_key, uid, p_endpoint) returning * into existing;
  update public.ai_usage_periods set reserved_count = reserved_count + 1, daily_message_count = daily_message_count + 1, updated_at = now() where user_id = uid and period_start = month_start;
  return jsonb_build_object('allowed', true, 'reservation_id', existing.id, 'message_count', r.message_count + r.reserved_count + 1, 'limit', 150);
end $$;
create or replace function public.complete_ai_message(p_reservation_id uuid, p_input_tokens integer default 0, p_output_tokens integer default 0, p_cost_usd numeric default 0)
returns jsonb language plpgsql security definer set search_path = public as $$
declare x public.ai_usage_reservations; uid uuid := auth.uid(); month_start date := date_trunc('month', current_date)::date;
begin
  select * into x from public.ai_usage_reservations where id = p_reservation_id for update;
  if x.user_id is distinct from uid or x.status <> 'reserved' then return jsonb_build_object('ok', false); end if;
  update public.ai_usage_reservations set status = 'completed', finished_at = now() where id = x.id;
  update public.ai_usage_periods set reserved_count = greatest(0, reserved_count - 1), message_count = message_count + 1, completed_count = completed_count + 1, estimated_cost_usd = estimated_cost_usd + coalesce(p_cost_usd, 0), updated_at = now() where user_id = uid and period_start = month_start;
  return jsonb_build_object('ok', true);
end $$;
create or replace function public.refund_ai_message(p_reservation_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare x public.ai_usage_reservations; uid uuid := auth.uid(); month_start date := date_trunc('month', current_date)::date;
begin
  select * into x from public.ai_usage_reservations where id = p_reservation_id for update;
  if x.user_id is distinct from uid or x.status <> 'reserved' then return jsonb_build_object('ok', false); end if;
  update public.ai_usage_reservations set status = 'refunded', finished_at = now() where id = x.id;
  update public.ai_usage_periods set reserved_count = greatest(0, reserved_count - 1), daily_message_count = greatest(0, daily_message_count - 1), failed_count = failed_count + 1, updated_at = now() where user_id = uid and period_start = month_start;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.get_ai_usage_stats(uuid) from public;
revoke all on function public.reserve_ai_message(text,text) from public;
revoke all on function public.complete_ai_message(uuid,integer,integer,numeric) from public;
revoke all on function public.refund_ai_message(uuid) from public;
grant execute on function public.get_ai_usage_stats(uuid) to authenticated;
grant execute on function public.reserve_ai_message(text,text) to authenticated;
grant execute on function public.complete_ai_message(uuid,integer,integer,numeric) to authenticated;
grant execute on function public.refund_ai_message(uuid) to authenticated
