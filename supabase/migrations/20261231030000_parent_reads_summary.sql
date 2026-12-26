-- Roditelj čita sažetak: /api/parent/child-dashboard i parent_child_plan_summary.
--
-- REDOSLIJED: primijeni tek kad je objavljena verzija modula roditelji u kojoj
-- lib/roditelji/useChildDetail.js više ne čita tablice iz preglednika. Prije toga
-- stranica /roditelji/dijete/[childId] ostaje bez podataka.
begin;

drop policy if exists "parent_read_child_activity"           on public.activity_events;
drop policy if exists "parent_read_child_checklist"          on public.checklist_progress;
drop policy if exists "parent_read_child_plans"              on public.study_plans;
drop policy if exists "parent_read_child_plan_weeks"         on public.plan_weeks;
drop policy if exists "parent_read_child_predmet_progress"   on public.user_predmet_progress;
drop policy if exists "parent_read_child_targets"            on public.user_target_studiji;
drop policy if exists "parent_read_child_simulator_attempts" on public.simulator_attempts;

commit;
