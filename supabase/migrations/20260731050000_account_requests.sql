create table if not exists public.account_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  request_type text not null check (request_type in ('export', 'delete')),
  status text not null default 'requested' check (status in ('requested', 'processing', 'completed', 'cancelled')),
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
alter table public.account_requests enable row level security;
drop policy if exists "account_requests_owner_select" on public.account_requests;
create policy "account_requests_owner_select" on public.account_requests for select using (auth.uid() = user_id);
drop policy if exists "account_requests_owner_insert" on public.account_requests;
create policy "account_requests_owner_insert" on public.account_requests for insert with check (auth.uid() = user_id)
