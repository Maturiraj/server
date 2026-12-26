create table public.ai_usage_monthly (
  user_id uuid not null references auth.users(id) on delete cascade,
  period date not null,
  spent_microusd bigint not null default 0 check (spent_microusd >= 0),
  reserved_microusd bigint not null default 0 check (reserved_microusd >= 0),
  primary key (user_id, period)
);
create table public.ai_usage_reservations (
  request_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  period date not null,
  feature text not null,
  model text not null,
  reserved_microusd bigint not null check (reserved_microusd > 0),
  actual_microusd bigint check (actual_microusd >= 0),
  state text not null default 'reserved' check (state in ('reserved','uncertain','completed','released')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index ai_usage_reservations_user_period_idx on public.ai_usage_reservations(user_id, period);
create table public.ai_usage_events (
  request_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  period date not null,
  feature text not null,
  model text not null,
  input_tokens integer not null check (input_tokens >= 0),
  output_tokens integer not null check (output_tokens >= 0),
  cache_read_tokens integer not null check (cache_read_tokens >= 0),
  cache_write_tokens integer not null check (cache_write_tokens >= 0),
  actual_microusd bigint not null check (actual_microusd >= 0),
  price_version text not null,
  created_at timestamptz not null default now()
);
create index ai_usage_events_user_period_idx on public.ai_usage_events(user_id, period);
alter table public.ai_usage_monthly enable row level security;
alter table public.ai_usage_reservations enable row level security;
alter table public.ai_usage_events enable row level security;
revoke all on public.ai_usage_monthly, public.ai_usage_reservations, public.ai_usage_events from public, anon, authenticated;
