-- Učenik sam vidi tko ima uvid u njegov napredak i može ga ukinuti, bez obzira na to
-- je li veza nastala pozivom e-poštom ili obiteljskim pozivom.
begin;

create or replace function public.get_my_parent_links() returns jsonb
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', l.id, 'name', public.family_display_name(l.parent_id), 'linked_at', l.linked_at) order by l.linked_at, l.id), '[]'::jsonb)
  from (
    -- Isti roditelj može imati dvije veze (npr. nakon promjene e-pošte učenika).
    select distinct on (pc.parent_id) pc.id, pc.parent_id, pc.linked_at
    from public.parent_children pc
    where pc.child_id = auth.uid() and pc.status = 'linked'
    order by pc.parent_id, pc.linked_at, pc.id
  ) l
$$;

-- Briše sve veze tog roditelja s učenikom, pa on odmah gubi uvid. Članstvo u obitelji i
-- zajednički plan ostaju; za njih postoji remove_family_member.
create or replace function public.leave_parent_link(p_link_id uuid) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_parent uuid;
begin
  select pc.parent_id into v_parent from public.parent_children pc
   where pc.id = p_link_id and pc.child_id = auth.uid() and pc.status = 'linked';
  if not found then return false; end if;

  for attempt in 1 .. 5 loop
    begin
      -- Ranije poslan poziv ne smije vratiti uvid bez nove odluke učenika. Pozivi idu
      -- prvi, istim redom kao u respond_to_family_invite: ako roditelj upravo prihvaća,
      -- ovdje se čeka, pa sljedeća naredba obriše i tu vezu.
      delete from public.family_invites i
       where i.created_by = auth.uid() and i.role = 'parent' and i.status = 'pending';
      delete from public.parent_children pc where pc.child_id = auth.uid() and pc.parent_id = v_parent;
      return true;
    exception when deadlock_detected then
      -- remove_family_member zaključava obrnutim redom.
      if attempt = 5 then raise; end if;
    end;
  end loop;
end $$;

revoke all on function public.get_my_parent_links() from public, anon, authenticated, service_role;
revoke all on function public.leave_parent_link(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_my_parent_links() to authenticated;
grant execute on function public.leave_parent_link(uuid) to authenticated;

commit;
