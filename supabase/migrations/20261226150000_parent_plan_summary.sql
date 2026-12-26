-- Roditelj čita sažetak plana učenja povezanog djeteta: postoji li plan i koliki je
-- postotak odrađen. Samo dodaje funkciju.
begin;

create or replace function public.parent_child_plan_summary(p_child_id uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  v_plan uuid;
  v_pct  integer;
begin
  -- Isti uvjet kao ruta /api/parent/child-dashboard.
  if not exists (
    select 1 from public.parent_children pc
    where pc.parent_id = auth.uid() and pc.child_id = p_child_id and pc.status = 'linked'
      and pc.consent_version = 'v2' and pc.consent_decided_at is not null
  ) then
    raise exception 'PARENT_LINK_REQUIRED' using errcode = '42501';
  end if;

  select p.id into v_plan from public.study_plans p
   where p.user_id = p_child_id and p.is_active order by p.created_at desc, p.id limit 1;
  if v_plan is null then return jsonb_build_object('has_plan', false, 'pct', null); end if;

  -- Plan bez tjedana nema postotak: to nije 0 %.
  select round(100.0 * count(*) filter (where w.completed) / nullif(count(*), 0)) into v_pct
    from public.plan_weeks w where w.plan_id = v_plan;
  return jsonb_build_object('has_plan', true, 'pct', v_pct);
end $$;
revoke all on function public.parent_child_plan_summary(uuid) from public, anon, authenticated, service_role;
grant execute on function public.parent_child_plan_summary(uuid) to authenticated;

commit;
