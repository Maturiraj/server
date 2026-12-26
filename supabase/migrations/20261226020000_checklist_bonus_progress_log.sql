-- Bodovi i postignuća checkliste te dnevnik učenja.
begin;

-- checklist_config: jedan redak po korisniku, RLS "all own" već postoji.
alter table public.checklist_config
  add column if not exists bonus_xp     integer not null default 0 check (bonus_xp >= 0),
  add column if not exists bonuses      jsonb   not null default '{"cats":{},"streakAwarded":0,"pct100":false}'
    check (jsonb_typeof(bonuses) = 'object'),
  add column if not exists achievements jsonb   not null default '[]'
    check (jsonb_typeof(achievements) = 'array');
grant select, insert, update on public.checklist_config to authenticated;

-- progress_log na postojećoj bazi već može postojati, ali bez traga u
-- migracijama. Zato se tablica stvara samo ako je nema, a kolone dopunjuju.
create table if not exists public.progress_log (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  plan_id     uuid references public.study_plans(id) on delete cascade,
  subject_id  text,
  logged_date date not null default current_date,
  hours_spent numeric not null default 0 check (hours_spent >= 0),
  created_at  timestamptz not null default now()
);
alter table public.progress_log
  add column if not exists week_id uuid references public.plan_weeks(id) on delete set null,
  add column if not exists mood    smallint check (mood between 1 and 5),
  add column if not exists notes   text;

create index if not exists idx_progress_log_user_date on public.progress_log (user_id, logged_date);
create index if not exists idx_progress_log_week on public.progress_log (week_id);

alter table public.progress_log enable row level security;
revoke all on public.progress_log from public, anon;
grant select, insert, delete on public.progress_log to authenticated;
grant select on public.progress_log to service_role;

drop policy if exists "progress_log: select own" on public.progress_log;
create policy "progress_log: select own" on public.progress_log for select
  to authenticated using (auth.uid() = user_id);
drop policy if exists "progress_log: insert own" on public.progress_log;
create policy "progress_log: insert own" on public.progress_log for insert
  to authenticated with check (auth.uid() = user_id);
drop policy if exists "progress_log: delete own" on public.progress_log;
create policy "progress_log: delete own" on public.progress_log for delete
  to authenticated using (auth.uid() = user_id);

commit;
