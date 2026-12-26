create table if not exists public.pro_trials (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  started_at timestamptz not null default now(),
  ends_at timestamptz not null,
  status text not null default 'active' check (status in ('active', 'expired', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > started_at)
);
create index if not exists pro_trials_active_idx
  on public.pro_trials(user_id, ends_at)
  where status = 'active';
alter table public.pro_trials enable row level security;
drop policy if exists pro_trials_owner_select on public.pro_trials;
create policy pro_trials_owner_select on public.pro_trials
  for select using (user_id = auth.uid());
create or replace function public.get_pro_trial_status()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.pro_trials;
begin
  if auth.uid() is null then
    return jsonb_build_object('authenticated', false, 'eligible', false, 'active', false);
  end if;

  select * into t
  from public.pro_trials
  where user_id = auth.uid()
  order by created_at desc
  limit 1;

  if t.id is null then
    return jsonb_build_object('authenticated', true, 'eligible', true, 'active', false);
  end if;

  if t.status = 'active' and t.ends_at > now() then
    return jsonb_build_object(
      'authenticated', true, 'eligible', false, 'active', true,
      'started_at', t.started_at, 'ends_at', t.ends_at
    );
  end if;

  if t.status = 'active' then
    update public.pro_trials
    set status = 'expired', updated_at = now()
    where id = t.id;
  end if;

  return jsonb_build_object(
    'authenticated', true, 'eligible', false, 'active', false,
    'started_at', t.started_at, 'ends_at', t.ends_at
  );
end;
$$;
create or replace function public.start_pro_trial()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  t public.pro_trials;
begin
  if uid is null then
    return jsonb_build_object('started', false, 'reason', 'unauthenticated');
  end if;

  -- A trial is a one-time account entitlement, never a browser entitlement.
  select * into t from public.pro_trials where user_id = uid for update;
  if t.id is not null then
    if t.status = 'active' and t.ends_at > now() then
      return jsonb_build_object('started', false, 'reason', 'already_active', 'started_at', t.started_at, 'ends_at', t.ends_at);
    end if;
    return jsonb_build_object('started', false, 'reason', 'already_used', 'started_at', t.started_at, 'ends_at', t.ends_at);
  end if;

  insert into public.pro_trials(user_id, started_at, ends_at)
  values (uid, now(), now() + interval '3 days')
  returning * into t;

  return jsonb_build_object('started', true, 'started_at', t.started_at, 'ends_at', t.ends_at);
end;
$$;
revoke all on function public.get_pro_trial_status() from public;
revoke all on function public.start_pro_trial() from public;
grant execute on function public.get_pro_trial_status() to authenticated;
grant execute on function public.start_pro_trial() to authenticated
