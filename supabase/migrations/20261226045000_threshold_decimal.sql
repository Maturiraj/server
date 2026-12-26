-- Bodovni prag je decimalan (npr. 654,3). numeric bez zadanog broja decimala ništa ne
-- zaokružuje. Postojeće cijele vrijednosti ostaju iste dok ih ne zamijeni izvor.
begin;

do $$
declare
  v_def     text;
  v_options text[];
  v_grant   record;
  v_grants  text[] := '{}';
begin
  if (select atttypid from pg_attribute where attrelid = 'public.pragovi_staging'::regclass and attname = 'prag') <> 'numeric'::regtype then
    alter table public.pragovi_staging alter column prag type numeric;
  end if;
  if (select atttypid from pg_attribute where attrelid = 'public.pragovi'::regclass and attname = 'prag') = 'numeric'::regtype then return; end if;

  -- Tip se ne može mijenjati dok ga pogled koristi. Pogled se vraća točno kakav je bio,
  -- s istim pravima i postavkama. Ako na praga ovisi još nešto, migracija pada i ne mijenja ništa.
  select pg_get_viewdef(c.oid), c.reloptions into v_def, v_options from pg_class c where c.oid = 'public.studiji_view'::regclass;
  for v_grant in
    select a.privilege_type, a.is_grantable, coalesce(quote_ident(r.rolname), 'public') as grantee
    from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a left join pg_roles r on r.oid = a.grantee
    where c.oid = 'public.studiji_view'::regclass and a.grantee <> c.relowner
  loop
    v_grants := v_grants || format('grant %s on public.studiji_view to %s%s', v_grant.privilege_type, v_grant.grantee,
      case when v_grant.is_grantable then ' with grant option' else '' end);
  end loop;

  drop view public.studiji_view;
  alter table public.pragovi alter column prag type numeric;
  execute 'create view public.studiji_view'
    || coalesce(' with (' || array_to_string(v_options, ', ') || ')', '') || ' as ' || v_def;
  revoke all on public.studiji_view from public, anon, authenticated, service_role;
  for i in 1 .. cardinality(v_grants) loop execute v_grants[i]; end loop;
end $$;

commit;
