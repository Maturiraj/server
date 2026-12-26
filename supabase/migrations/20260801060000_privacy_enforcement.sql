-- Atomic privacy preference update: value, consent history and audit event
-- are committed together or none of them is committed.
create or replace function public.update_privacy_settings(
  p_privacy jsonb,
  p_changed jsonb default '{}'::jsonb,
  p_source text default 'settings'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  item record;
  consent_status text;
  result jsonb;
begin
  if uid is null then raise exception 'Authentication required' using errcode = '42501'; end if;

  insert into public.user_settings (user_id, privacy)
  values (uid, coalesce(p_privacy, '{}'::jsonb))
  on conflict (user_id) do update
    set privacy = excluded.privacy, updated_at = now();

  for item in select key, value from jsonb_each(coalesce(p_changed, '{}'::jsonb)) loop
    consent_status := case when item.value #>> '{}' = 'true' then 'accepted' else 'withdrawn' end;
    if item.key in ('personalization','analytics','aiPersonalization','parentSharing','marketing') then
      insert into public.privacy_consents (user_id, consent_type, version, status, accepted_at, withdrawn_at, source)
      values (uid, item.key, 'v2', consent_status,
        case when consent_status = 'accepted' then now() else null end,
        case when consent_status = 'withdrawn' then now() else null end,
        left(coalesce(p_source, 'settings'), 40));
    end if;
  end loop;

  insert into public.privacy_audit_events (user_id, event_type, metadata)
  values (uid, 'preference_changed', jsonb_build_object(
    'changedSettings', coalesce(p_changed, '{}'::jsonb),
    'source', left(coalesce(p_source, 'settings'), 40)
  ));

  select privacy into result from public.user_settings where user_id = uid;
  return result;
end;
$$;
revoke all on function public.update_privacy_settings(jsonb,jsonb,text) from public;
grant execute on function public.update_privacy_settings(jsonb,jsonb,text) to authenticated;
create or replace function public.anonymize_user_analytics(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.analytics_events
  set user_id = null,
      meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('anonymized', true)
  where user_id = p_user_id;
end;
$$;
revoke all on function public.anonymize_user_analytics(uuid) from public;
grant execute on function public.anonymize_user_analytics(uuid) to service_role
