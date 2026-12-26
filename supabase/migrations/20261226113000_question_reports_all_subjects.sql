-- Prijava greške u zadatku za sve predmete, s prijavom ili bez nje.
-- Proširuje tablicu igre: postojeća ruta igre i obrada u administraciji rade dalje.
begin;

alter table public.game_question_reports
  alter column user_id drop not null,
  add column subject text not null default 'hrv' check (subject ~ '^[a-z]{2,12}$'),
  add column source text not null default 'igra' check (source in ('igra', 'ispit', 'skripta')),
  drop constraint if exists game_question_reports_reason_check,
  add constraint game_question_reports_reason_check
    check (reason in ('incorrect', 'ambiguous', 'outdated', 'typo', 'media', 'other'));
create index game_question_reports_created_idx on public.game_question_reports (created_at);

-- Upis ide samo kroz poslužitelj; izravan upis zaobišao bi ograničenje zahtjeva.
drop policy if exists "users create own reports" on public.game_question_reports;
revoke all on public.game_question_reports from public, anon, authenticated;
grant select on public.game_question_reports to authenticated; -- RLS: samo vlastite
grant select, insert on public.game_question_reports to service_role;

-- Ne prima ni račun ni adresu, pa prijava ne vodi do osobe.
create function public.submit_question_report(
  p_subject text, p_source text, p_question text, p_reason text, p_details text
) returns text
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if coalesce(p_source, '') not in ('ispit', 'skripta')
     or coalesce(p_question, '') !~ '^[A-Za-z0-9_.:-]{1,120}$'
     or length(p_details) > 300 then
    raise exception 'QUESTION_REPORT_INVALID' using errcode = '22023';
  end if;

  -- Redom, da istodobni zahtjevi ne prođu dnevnu granicu.
  perform pg_advisory_xact_lock(hashtext('question_reports'));
  delete from public.game_question_reports r
   where r.created_at < now() - interval '1 year'
      or (r.status in ('resolved', 'dismissed') and r.created_at < now() - interval '180 days');
  if (select count(*) from public.game_question_reports r where r.created_at > now() - interval '1 day') >= 500 then
    return 'limited';
  end if;

  insert into public.game_question_reports (subject, source, question_id, reason, details)
  values (p_subject, p_source, p_question, p_reason, nullif(btrim(p_details), ''));
  return 'ok';
end $$;
revoke all on function public.submit_question_report(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.submit_question_report(text, text, text, text, text) to service_role;

-- Pregled za administraciju. Status mijenja postojeća radnja question.resolve.
create function maturiraj_admin.read_question_reports(subject_filter text, closed boolean, page_number integer)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  page_index integer := least(greatest(coalesce(page_number, 0), 0), 10000);
begin
  perform maturiraj_admin.require_admin();
  return (select jsonb_build_object('rows', coalesce(jsonb_agg(to_jsonb(rows)), '[]'::jsonb)) from (
    select r.id, r.subject, r.source, r.question_id, r.reason, r.details, r.status, r.created_at,
      (select count(*) from public.game_question_reports o
        where o.subject = r.subject and o.question_id = r.question_id and o.status in ('open', 'reviewed')) as open_for_question
    from public.game_question_reports r
    where (r.status in ('resolved', 'dismissed')) = coalesce(closed, false)
      and (coalesce(subject_filter, '') = '' or r.subject = subject_filter)
    order by r.created_at desc, r.id offset (page_index * 25) limit 26
  ) rows);
end $$;
create function public.admin_question_reports(subject_filter text, closed boolean, page_number integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select maturiraj_admin.read_question_reports(subject_filter, closed, page_number)
$$;
revoke all on function maturiraj_admin.read_question_reports(text, boolean, integer),
  public.admin_question_reports(text, boolean, integer) from public, anon, authenticated, service_role;
grant execute on function maturiraj_admin.read_question_reports(text, boolean, integer),
  public.admin_question_reports(text, boolean, integer) to authenticated;

commit;
