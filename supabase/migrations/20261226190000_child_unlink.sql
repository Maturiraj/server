-- Učenik sam vidi tko ima uvid u njegov napredak i može ga ukinuti, bez obzira na to
-- je li veza nastala pozivom e-poštom ili obiteljskim pozivom.
begin;

create or replace function public.get_my_parent_links() returns jsonb
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', pc.id, 'name', public.family_display_name(pc.parent_id), 'linked_at', pc.linked_at) order by pc.linked_at, pc.id), '[]'::jsonb)
  from public.parent_children pc
  where pc.child_id = auth.uid() and pc.status = 'linked'
$$;

-- Briše vezu, pa roditelj odmah gubi uvid. Članstvo u obitelji i zajednički plan
-- ostaju; za njih postoji remove_family_member.
create or replace function public.leave_parent_link(p_link_id uuid) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  delete from public.parent_children pc
   where pc.id = p_link_id and pc.child_id = auth.uid() and pc.status = 'linked';
  if not found then return false; end if;
  -- Ranije poslan poziv ne smije vratiti uvid bez nove odluke učenika.
  delete from public.family_invites i
   where i.created_by = auth.uid() and i.role = 'parent' and i.status = 'pending';
  return true;
end $$;

revoke all on function public.get_my_parent_links() from public, anon, authenticated, service_role;
revoke all on function public.leave_parent_link(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_my_parent_links() to authenticated;
grant execute on function public.leave_parent_link(uuid) to authenticated;

commit;
