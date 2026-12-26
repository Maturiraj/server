-- Persistent state for the live Plan + Score onboarding.
-- The preview remains local when the visitor is anonymous; authenticated users
-- get one private progress record that can be resumed across devices.
create table if not exists public.plan_score_progress (
  user_id uuid primary key references auth.users (id) on delete cascade,
  target jsonb not null default '{}'::jsonb,
  diagnostic jsonb not null default '{}'::jsonb,
  score jsonb not null default '{}'::jsonb,
  daily_mission jsonb not null default '{}'::jsonb,
  current_step smallint not null default 0 check (current_step between 0 and 4),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.plan_score_progress enable row level security;
drop policy if exists "plan_score_progress_owner_select" on public.plan_score_progress;
create policy "plan_score_progress_owner_select"
  on public.plan_score_progress for select
  using (auth.uid() = user_id);
drop policy if exists "plan_score_progress_owner_insert" on public.plan_score_progress;
create policy "plan_score_progress_owner_insert"
  on public.plan_score_progress for insert
  with check (auth.uid() = user_id);
drop policy if exists "plan_score_progress_owner_update" on public.plan_score_progress;
create policy "plan_score_progress_owner_update"
  on public.plan_score_progress for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
create index if not exists plan_score_progress_updated_idx
  on public.plan_score_progress (updated_at desc)
