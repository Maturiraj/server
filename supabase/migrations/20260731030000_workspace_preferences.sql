create table if not exists public.user_workspace_preferences (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  global_config jsonb not null default '{}'::jsonb,
  module_configs jsonb not null default '{}'::jsonb,
  active_space_mode text not null default 'constellation' check (active_space_mode in ('constellation', 'canvas')),
  schema_version integer not null default 2,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.user_workspace_preferences enable row level security;
drop policy if exists "workspace_preferences_owner_select" on public.user_workspace_preferences;
create policy "workspace_preferences_owner_select"
  on public.user_workspace_preferences for select
  using (auth.uid() = user_id);
drop policy if exists "workspace_preferences_owner_insert" on public.user_workspace_preferences;
create policy "workspace_preferences_owner_insert"
  on public.user_workspace_preferences for insert
  with check (auth.uid() = user_id);
drop policy if exists "workspace_preferences_owner_update" on public.user_workspace_preferences;
create policy "workspace_preferences_owner_update"
  on public.user_workspace_preferences for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
drop policy if exists "workspace_preferences_owner_delete" on public.user_workspace_preferences;
create policy "workspace_preferences_owner_delete"
  on public.user_workspace_preferences for delete
  using (auth.uid() = user_id);
create index if not exists user_workspace_preferences_updated_idx
  on public.user_workspace_preferences (updated_at desc);
create or replace function public.set_user_workspace_preferences_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
drop trigger if exists user_workspace_preferences_updated_at on public.user_workspace_preferences;
create trigger user_workspace_preferences_updated_at
before update on public.user_workspace_preferences
for each row execute function public.set_user_workspace_preferences_updated_at()
