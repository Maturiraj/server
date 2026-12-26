create table if not exists public.user_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  category text not null check (category in ('dailyMission','studyReminder','weeklyReport','simulation','aiDiscere','billing','parentDigest','system')),
  title text not null check (char_length(title) between 1 and 180),
  body text not null check (char_length(body) between 1 and 2000),
  href text,
  metadata jsonb not null default '{}'::jsonb,
  dedupe_key text,
  read_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  expires_at timestamptz
);
update public.user_settings
set notifications = jsonb_build_object(
  'schemaVersion', 2,
  'categories', jsonb_build_object(
    'dailyMission', jsonb_build_object('inApp', coalesce((notifications->>'dailyMission')::boolean, true), 'email', false, 'push', false),
    'studyReminder', jsonb_build_object('inApp', coalesce((notifications->>'studyReminder')::boolean, true), 'email', false, 'push', false),
    'weeklyReport', jsonb_build_object('inApp', coalesce((notifications->>'weeklyReport')::boolean, true), 'email', true, 'push', false),
    'simulation', jsonb_build_object('inApp', coalesce((notifications->>'simulation')::boolean, true), 'email', false, 'push', false),
    'aiDiscere', jsonb_build_object('inApp', coalesce((notifications->>'aiDiscere')::boolean, true), 'email', false, 'push', false),
    'billing', jsonb_build_object('inApp', true, 'email', true, 'push', false),
    'parentDigest', jsonb_build_object('inApp', coalesce((notifications->>'parentDigest')::boolean, true), 'email', false, 'push', false),
    'system', jsonb_build_object('inApp', true, 'email', true, 'push', false)
  ),
  'schedule', jsonb_build_object(
    'timezone', 'Europe/Zagreb',
    'quietHours', jsonb_build_object('enabled', true, 'start', '22:00', 'end', '07:00'),
    'allowedDays', jsonb_build_array('mon', 'tue', 'wed', 'thu', 'fri'),
    'preferredStudyTime', '18:00'
  ),
  'digest', jsonb_build_object('weeklyEnabled', true, 'day', 'sun', 'time', '18:00')
)
where coalesce(case when notifications->>'schemaVersion' ~ '^[0-9]+$' then (notifications->>'schemaVersion')::integer else 0 end, 0) < 2;
create unique index if not exists user_notifications_dedupe_idx
  on public.user_notifications (user_id, dedupe_key)
  where dedupe_key is not null;
create index if not exists user_notifications_user_created_idx
  on public.user_notifications (user_id, created_at desc);
create index if not exists user_notifications_user_unread_idx
  on public.user_notifications (user_id, read_at, created_at desc)
  where archived_at is null;
create index if not exists user_notifications_user_category_idx
  on public.user_notifications (user_id, category, created_at desc);
alter table public.user_notifications enable row level security;
drop policy if exists "user_notifications_owner_select" on public.user_notifications;
create policy "user_notifications_owner_select" on public.user_notifications
  for select using (auth.uid() = user_id);
drop policy if exists "user_notifications_owner_update" on public.user_notifications;
create policy "user_notifications_owner_update" on public.user_notifications
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create table if not exists public.notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  notification_id uuid references public.user_notifications(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  channel text not null check (channel in ('email','push','inApp')),
  status text not null default 'pending' check (status in ('pending','sent','failed','skipped')),
  attempts integer not null default 0 check (attempts >= 0),
  provider_message_id text,
  error_code text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create unique index if not exists notification_deliveries_once_idx
  on public.notification_deliveries (notification_id, channel);
create index if not exists notification_deliveries_user_created_idx
  on public.notification_deliveries (user_id, created_at desc);
alter table public.notification_deliveries enable row level security;
drop policy if exists "notification_deliveries_owner_select" on public.notification_deliveries;
create policy "notification_deliveries_owner_select" on public.notification_deliveries
  for select using (auth.uid() = user_id);
create or replace function public.create_user_notification(
  p_user_id uuid,
  p_category text,
  p_title text,
  p_body text,
  p_href text default null,
  p_metadata jsonb default '{}'::jsonb,
  p_dedupe_key text default null,
  p_expires_at timestamptz default null
)
returns public.user_notifications
language sql
security definer
set search_path = public
as $$
  insert into public.user_notifications (user_id, category, title, body, href, metadata, dedupe_key, expires_at)
  values (p_user_id, p_category, p_title, p_body, nullif(p_href, ''), coalesce(p_metadata, '{}'::jsonb), p_dedupe_key, p_expires_at)
  on conflict (user_id, dedupe_key) where dedupe_key is not null do update
    set title = excluded.title, body = excluded.body, href = excluded.href, metadata = excluded.metadata, expires_at = excluded.expires_at
  returning *;
$$;
revoke all on function public.create_user_notification(uuid,text,text,text,text,jsonb,text,timestamptz) from public;
grant execute on function public.create_user_notification(uuid,text,text,text,text,jsonb,text,timestamptz) to service_role
