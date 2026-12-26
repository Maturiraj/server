create table if not exists public.user_settings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  profile jsonb not null default '{}'::jsonb,
  learning jsonb not null default '{}'::jsonb,
  notifications jsonb not null default '{}'::jsonb,
  privacy jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.user_settings enable row level security;
drop policy if exists "user_settings_owner_select" on public.user_settings;
create policy "user_settings_owner_select" on public.user_settings
  for select using (auth.uid() = user_id);
drop policy if exists "user_settings_owner_insert" on public.user_settings;
create policy "user_settings_owner_insert" on public.user_settings
  for insert with check (auth.uid() = user_id);
drop policy if exists "user_settings_owner_update" on public.user_settings;
create policy "user_settings_owner_update" on public.user_settings
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "user_settings_owner_delete" on public.user_settings;
create policy "user_settings_owner_delete" on public.user_settings
  for delete using (auth.uid() = user_id);
create index if not exists user_settings_updated_idx
  on public.user_settings (updated_at desc);
create or replace function public.set_user_settings_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
drop trigger if exists user_settings_updated_at on public.user_settings;
create trigger user_settings_updated_at
before update on public.user_settings
for each row execute function public.set_user_settings_updated_at()
