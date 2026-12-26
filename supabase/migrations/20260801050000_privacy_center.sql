alter table public.account_requests
  add column if not exists requested_at timestamptz not null default now(),
  add column if not exists scheduled_for timestamptz,
  add column if not exists verification_status text not null default 'not_required',
  add column if not exists cancelled_at timestamptz,
  add column if not exists failure_code text,
  add column if not exists processed_by uuid references auth.users(id) on delete set null,
  add column if not exists download_path text,
  add column if not exists download_expires_at timestamptz;
alter table public.account_requests
  drop constraint if exists account_requests_status_check;
alter table public.account_requests
  add constraint account_requests_status_check
  check (status in ('requested', 'pending_review', 'processing', 'completed', 'failed', 'cancelled'));
insert into storage.buckets (id, name, public)
values ('privacy-exports', 'privacy-exports', false)
on conflict (id) do update set public = false;
update public.user_settings
set privacy = jsonb_build_object(
  'schemaVersion', 2,
  'personalization', jsonb_build_object('enabled', coalesce(case when privacy->'personalization'->>'enabled' is not null then (privacy->'personalization'->>'enabled')::boolean else (privacy->>'personalization')::boolean end, true)),
  'analytics', jsonb_build_object('productEnabled', coalesce(case when privacy->'analytics'->>'productEnabled' is not null then (privacy->'analytics'->>'productEnabled')::boolean else (privacy->>'analytics')::boolean end, true)),
  'aiPersonalization', jsonb_build_object('enabled', true),
  'parentSharing', jsonb_build_object('enabled', true),
  'marketing', jsonb_build_object('enabled', false)
)
where coalesce(case when privacy->>'schemaVersion' ~ '^[0-9]+$' then (privacy->>'schemaVersion')::integer else 0 end, 0) < 2;
alter table public.account_requests
  drop constraint if exists account_requests_verification_status_check;
alter table public.account_requests
  add constraint account_requests_verification_status_check
  check (verification_status in ('not_required', 'pending', 'verified', 'rejected'));
create index if not exists account_requests_user_created_idx
  on public.account_requests (user_id, created_at desc);
create table if not exists public.privacy_consents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  consent_type text not null check (consent_type in ('personalization','analytics','aiPersonalization','parentSharing','marketing')),
  version text not null,
  status text not null check (status in ('accepted','withdrawn')),
  accepted_at timestamptz,
  withdrawn_at timestamptz,
  source text not null default 'settings',
  created_at timestamptz not null default now()
);
create index if not exists privacy_consents_user_created_idx
  on public.privacy_consents (user_id, created_at desc);
create index if not exists privacy_consents_user_type_idx
  on public.privacy_consents (user_id, consent_type, created_at desc);
alter table public.privacy_consents enable row level security;
drop policy if exists "privacy_consents_owner_select" on public.privacy_consents;
create policy "privacy_consents_owner_select" on public.privacy_consents
  for select using (auth.uid() = user_id);
create table if not exists public.privacy_audit_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  event_type text not null check (event_type in ('preference_changed','consent_accepted','consent_withdrawn','inventory_opened','export_requested','export_completed','delete_requested','delete_cancelled','personalization_data_deleted')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists privacy_audit_user_created_idx
  on public.privacy_audit_events (user_id, created_at desc);
alter table public.privacy_audit_events enable row level security;
drop policy if exists "privacy_audit_owner_select" on public.privacy_audit_events;
create policy "privacy_audit_owner_select" on public.privacy_audit_events
  for select using (auth.uid() = user_id);
create or replace function public.record_privacy_audit(
  p_event_type text,
  p_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  insert into public.privacy_audit_events (user_id, event_type, metadata)
  values (auth.uid(), p_event_type, coalesce(p_metadata, '{}'::jsonb));
end;
$$;
create or replace function public.record_privacy_consent(
  p_consent_type text,
  p_version text,
  p_status text,
  p_source text default 'settings'
)
returns public.privacy_consents
language plpgsql
security definer
set search_path = public
as $$
declare result public.privacy_consents;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_consent_type not in ('personalization','analytics','aiPersonalization','parentSharing','marketing') then raise exception 'Invalid consent type' using errcode = '22023'; end if;
  if p_status not in ('accepted','withdrawn') then raise exception 'Invalid consent status' using errcode = '22023'; end if;
  insert into public.privacy_consents (user_id, consent_type, version, status, accepted_at, withdrawn_at, source)
  values (auth.uid(), p_consent_type, left(p_version, 40), p_status, case when p_status = 'accepted' then now() else null end, case when p_status = 'withdrawn' then now() else null end, left(coalesce(p_source, 'settings'), 40))
  returning * into result;
  insert into public.privacy_audit_events (user_id, event_type, metadata)
  values (auth.uid(), case when p_status = 'accepted' then 'consent_accepted' else 'consent_withdrawn' end,
    jsonb_build_object('consentType', p_consent_type, 'source', left(coalesce(p_source, 'settings'), 40)));
  return result;
end;
$$;
revoke all on function public.record_privacy_audit(text,jsonb) from public;
grant execute on function public.record_privacy_audit(text,jsonb) to authenticated;
revoke all on function public.record_privacy_consent(text,text,text,text) from public;
grant execute on function public.record_privacy_consent(text,text,text,text) to authenticated;
create or replace function public.cancel_privacy_request(p_request_id uuid)
returns public.account_requests
language plpgsql
security definer
set search_path = public
as $$
declare result public.account_requests;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  update public.account_requests
  set status = 'cancelled', cancelled_at = now()
  where id = p_request_id
    and user_id = auth.uid()
    and request_type = 'delete'
    and status in ('requested', 'pending_review')
    and (scheduled_for is null or scheduled_for > now())
  returning * into result;
  if result.id is null then raise exception 'Request cannot be cancelled' using errcode = '22023'; end if;
  return result;
end;
$$;
revoke all on function public.cancel_privacy_request(uuid) from public;
grant execute on function public.cancel_privacy_request(uuid) to authenticated
