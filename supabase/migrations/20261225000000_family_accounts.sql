-- Obiteljski račun: jedan zajednički račun, svaki član ima vlastitu prijavu.
--
-- * account_roles   — je li korisnik roditelj ili student. NIJE ovlast: admin
--                     ostaje isključivo profiles.role = 'admin'.
-- * family_accounts — zajednički račun (obitelj) preko kojeg se dijeli plan.
-- * family_members  — član pripada najviše jednoj obitelji.
-- * family_invites  — jednokratni pozivi; u bazi je samo SHA-256 tokena.
--
-- Klijent nema izravan pristup obiteljskim tablicama: sve ide kroz SECURITY
-- DEFINER funkcije ispod. Uvid roditelja u napredak i dalje provodi postojeća
-- parent_children + consent v2 RLS shema; ovdje se samo upisuje veza nakon što
-- je STUDENT dao pristanak (prihvatio poziv roditelja ili sam pozvao roditelja).

begin;

create table public.account_roles (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  role       text not null check (role in ('student', 'parent')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.family_accounts (
  id         uuid primary key default gen_random_uuid(),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.family_members (
  user_id   uuid primary key references auth.users(id) on delete cascade,
  family_id uuid not null references public.family_accounts(id) on delete cascade,
  role      text not null check (role in ('student', 'parent')),
  joined_at timestamptz not null default now()
);
create index idx_family_members_family on public.family_members(family_id);

create table public.family_invites (
  id         uuid primary key default gen_random_uuid(),
  family_id  uuid not null references public.family_accounts(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  role       text not null check (role in ('student', 'parent')),
  token_hash text not null unique,
  status     text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  decided_at timestamptz
);
create index idx_family_invites_family on public.family_invites(family_id);

-- Trag izrade poziva za dnevnu granicu. Odvojen od family_invites jer se pozivi
-- i obitelji brišu, a granica (i slanje emailova) ne smije se time poništiti.
create table public.family_invite_log (
  user_id    uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index idx_family_invite_log on public.family_invite_log(user_id, created_at);

alter table public.family_invite_log enable row level security;
alter table public.account_roles   enable row level security;
alter table public.family_accounts enable row level security;
alter table public.family_members  enable row level security;
alter table public.family_invites  enable row level security;

revoke all on public.account_roles, public.family_accounts, public.family_members, public.family_invites,
  public.family_invite_log
  from public, anon, authenticated;
grant select on public.account_roles to authenticated;
grant all on public.account_roles, public.family_accounts, public.family_members, public.family_invites,
  public.family_invite_log
  to service_role;

create policy "account_roles_read_own" on public.account_roles for select
  to authenticated using (user_id = auth.uid());

-- Postojeći korisnici ne smiju biti ponovno pitani za ulogu.
insert into public.account_roles (user_id, role)
select id, case when raw_user_meta_data ->> 'role' = 'parent' then 'parent' else 'student' end
from auth.users
on conflict do nothing;

-- Brisanje studentova računa mora obrisati i vezu. Stari ON DELETE SET NULL na
-- povezanom retku krši parent_children_consent_state_v2 i blokira brisanje.
alter table public.parent_children drop constraint if exists parent_children_child_id_fkey;
alter table public.parent_children add constraint parent_children_child_id_fkey
  foreign key (child_id) references auth.users(id) on delete cascade;

-- ─── Interne pomoćne funkcije ───────────────────────────────────────────────

create function public.family_display_name(p_user_id uuid) returns text
language sql stable security definer set search_path = pg_catalog as $$
  select left(coalesce(
    nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
    nullif(btrim(u.raw_user_meta_data ->> 'name'), ''),
    nullif(split_part(u.email, '@', 1), ''),
    'Korisnik'), 80)
  from auth.users u where u.id = p_user_id
$$;

create function public.family_token_hash(p_token text) returns text
language sql immutable set search_path = pg_catalog as $$
  select encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
$$;

-- ─── Uloga računa ───────────────────────────────────────────────────────────

create function public.set_account_role(p_role text) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'FAMILY_UNAUTHENTICATED' using errcode = '42501'; end if;
  if p_role is null or p_role not in ('student', 'parent') then
    raise exception 'FAMILY_ROLE_INVALID';
  end if;
  if exists (select 1 from public.family_members m where m.user_id = v_user and m.role <> p_role) then
    raise exception 'FAMILY_ROLE_LOCKED';
  end if;
  insert into public.account_roles as r (user_id, role) values (v_user, p_role)
  on conflict (user_id) do update set role = excluded.role, updated_at = now();
  return p_role;
end $$;

-- ─── Pozivi ─────────────────────────────────────────────────────────────────

-- Roditelj poziva studenta, student poziva roditelja. Tako je u svakoj vezi
-- student taj koji je dao pristanak. Token se vraća samo ovdje, jednom.
create function public.create_family_invite() returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_user   uuid := auth.uid();
  v_role   text;
  v_family uuid;
  v_token  text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_invite public.family_invites%rowtype;
begin
  if v_user is null then raise exception 'FAMILY_UNAUTHENTICATED' using errcode = '42501'; end if;
  select r.role into v_role from public.account_roles r where r.user_id = v_user;
  if v_role is null then raise exception 'FAMILY_ROLE_REQUIRED'; end if;

  select m.family_id into v_family from public.family_members m where m.user_id = v_user;
  if v_family is null then
    insert into public.family_accounts (created_by) values (v_user) returning id into v_family;
    insert into public.family_members (user_id, family_id, role) values (v_user, v_family, v_role);
  end if;

  perform 1 from public.family_accounts f where f.id = v_family for update;
  delete from public.family_invites i
   where i.family_id = v_family and i.status = 'pending' and i.expires_at <= now();
  delete from public.family_invite_log l
   where l.user_id = v_user and l.created_at < now() - interval '1 day';
  if (select count(*) from public.family_invite_log l where l.user_id = v_user) >= 10
     or (select count(*) from public.family_invites i
          where i.family_id = v_family and i.status = 'pending') >= 5 then
    raise exception 'FAMILY_TOO_MANY_INVITES';
  end if;

  insert into public.family_invite_log (user_id) values (v_user);
  insert into public.family_invites (family_id, created_by, role, token_hash)
  values (v_family, v_user, case v_role when 'parent' then 'student' else 'parent' end,
          public.family_token_hash(v_token))
  returning * into v_invite;

  return jsonb_build_object('id', v_invite.id, 'role', v_invite.role,
                            'inviter_name', public.family_display_name(v_user),
                            'token', v_token, 'expires_at', v_invite.expires_at);
end $$;

-- Roditelji koje će student prihvaćanjem povezati: samo oni koji su bili u
-- obitelji kad je poziv nastao, tj. točno oni prikazani na ekranu pristanka.
create function public.family_invite_parents(p_invite_id uuid) returns setof uuid
language sql stable security definer set search_path = pg_catalog as $$
  select m.user_id
  from public.family_invites i
  join public.family_members m on m.family_id = i.family_id
  where i.id = p_invite_id and m.role = 'parent' and m.joined_at <= i.created_at
$$;

create function public.preview_family_invite(p_token text) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  v_invite public.family_invites%rowtype;
begin
  if auth.uid() is null then raise exception 'FAMILY_UNAUTHENTICATED' using errcode = '42501'; end if;
  select i.* into v_invite from public.family_invites i
  join public.family_members m on m.user_id = i.created_by and m.family_id = i.family_id
  where i.token_hash = public.family_token_hash(p_token)
    and i.status = 'pending' and i.expires_at > now();
  if not found then raise exception 'FAMILY_INVITE_INVALID'; end if;

  return jsonb_build_object(
    'role', v_invite.role,
    'inviter_name', public.family_display_name(v_invite.created_by),
    'is_own', v_invite.created_by = auth.uid(),
    'parents', case when v_invite.role = 'student' then
      (select coalesce(jsonb_agg(public.family_display_name(p)), '[]'::jsonb)
         from public.family_invite_parents(v_invite.id) p)
      else '[]'::jsonb end,
    'expires_at', v_invite.expires_at);
end $$;

create function public.respond_to_family_invite(p_token text, p_decision text) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_user    uuid := auth.uid();
  v_invite  public.family_invites%rowtype;
  v_role    text;
  v_current uuid;
begin
  if v_user is null then raise exception 'FAMILY_UNAUTHENTICATED' using errcode = '42501'; end if;
  if p_decision is null or p_decision not in ('accept', 'decline') then
    raise exception 'FAMILY_DECISION_INVALID';
  end if;

  select i.* into v_invite from public.family_invites i
  where i.token_hash = public.family_token_hash(p_token)
    and i.status = 'pending' and i.expires_at > now()
  for update;
  if not found or v_invite.created_by = v_user then raise exception 'FAMILY_INVITE_INVALID'; end if;

  if p_decision = 'decline' then
    update public.family_invites set status = 'declined', decided_at = now() where id = v_invite.id;
    return jsonb_build_object('status', 'declined');
  end if;

  perform 1 from public.family_accounts f where f.id = v_invite.family_id for update;
  -- Pozivatelj je u međuvremenu mogao napustiti obitelj.
  if not exists (select 1 from public.family_members m
                  where m.user_id = v_invite.created_by and m.family_id = v_invite.family_id) then
    raise exception 'FAMILY_INVITE_INVALID';
  end if;

  select r.role into v_role from public.account_roles r where r.user_id = v_user;
  if v_role is null then
    insert into public.account_roles (user_id, role) values (v_user, v_invite.role);
  elsif v_role <> v_invite.role then
    raise exception 'FAMILY_ROLE_MISMATCH';
  end if;

  select m.family_id into v_current from public.family_members m where m.user_id = v_user;
  if v_current = v_invite.family_id then
    -- Npr. drugo dijete poziva roditelja koji je već u istoj obitelji.
    null;
  else
    if v_current is not null then
      perform 1 from public.family_accounts f where f.id = v_current for update;
      if (select count(*) from public.family_members m where m.family_id = v_current) > 1 then
        raise exception 'FAMILY_ALREADY_MEMBER';
      end if;
      delete from public.family_accounts where id = v_current; -- prazna, samo ovaj član
    end if;
    -- Granica sprječava dijeljenje jednog plana izvan obitelji.
    if (select count(*) from public.family_members m
         where m.family_id = v_invite.family_id and m.role = v_invite.role)
       >= (case v_invite.role when 'parent' then 2 else 4 end) then
      raise exception 'FAMILY_FULL';
    end if;
    insert into public.family_members (user_id, family_id, role)
    values (v_user, v_invite.family_id, v_invite.role);
  end if;

  insert into public.parent_children as pc
    (parent_id, child_id, child_email, child_name, status, linked_at, consent_version, consent_decided_at)
  select l.parent_id, l.child_id,
         coalesce(nullif(lower(btrim(u.email)), ''), l.child_id::text),
         public.family_display_name(l.child_id), 'linked', now(), 'v2', now()
  from (
    select p as parent_id, v_user as child_id
      from public.family_invite_parents(v_invite.id) p where v_invite.role = 'student'
    union all
    select v_user, v_invite.created_by where v_invite.role = 'parent'
  ) l
  join auth.users u on u.id = l.child_id
  on conflict (parent_id, child_email) do update
    set child_id = excluded.child_id, status = 'linked', linked_at = now(),
        consent_version = 'v2', consent_decided_at = now();

  update public.family_invites set status = 'accepted', decided_at = now() where id = v_invite.id;
  return jsonb_build_object('status', 'accepted', 'role', v_invite.role);
end $$;

create function public.cancel_family_invite(p_invite_id uuid) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  delete from public.family_invites i
   where i.id = p_invite_id and i.created_by = auth.uid() and i.status = 'pending';
  return found;
end $$;

-- ─── Pregled i članstvo ─────────────────────────────────────────────────────

create function public.get_my_family() returns jsonb
language sql stable security definer set search_path = pg_catalog as $$
  select jsonb_build_object(
    'role', (select r.role from public.account_roles r where r.user_id = auth.uid()),
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', m.user_id, 'role', m.role, 'is_me', m.user_id = auth.uid(),
               'name', public.family_display_name(m.user_id)) order by m.role, m.joined_at)
      from public.family_members m
      where m.family_id = (select me.family_id from public.family_members me where me.user_id = auth.uid())
    ), '[]'::jsonb),
    'invites', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'role', i.role, 'expires_at', i.expires_at)
                       order by i.created_at)
      from public.family_invites i
      where i.created_by = auth.uid() and i.status = 'pending' and i.expires_at > now()
    ), '[]'::jsonb))
$$;

-- Svatko može otići sam (student time povlači pristanak); roditelj može ukloniti
-- studenta. Student ne može ukloniti roditelja, ali može otići.
create function public.remove_family_member(p_user_id uuid) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_me     public.family_members%rowtype;
  v_target public.family_members%rowtype;
begin
  select m.* into v_me from public.family_members m where m.user_id = auth.uid();
  if not found then return false; end if;
  perform 1 from public.family_accounts f where f.id = v_me.family_id for update;
  select m.* into v_target from public.family_members m
   where m.user_id = p_user_id and m.family_id = v_me.family_id;
  if not found then return false; end if;
  if v_target.user_id <> v_me.user_id and not (v_me.role = 'parent' and v_target.role = 'student') then
    raise exception 'FAMILY_FORBIDDEN' using errcode = '42501';
  end if;

  delete from public.parent_children pc
   using public.family_members m
   where m.family_id = v_me.family_id
     and ((pc.parent_id = p_user_id and pc.child_id = m.user_id)
       or (pc.child_id = p_user_id and pc.parent_id = m.user_id));
  delete from public.family_invites i where i.created_by = p_user_id and i.status = 'pending';
  delete from public.family_members m where m.user_id = p_user_id;
  delete from public.family_accounts f
   where f.id = v_me.family_id
     and not exists (select 1 from public.family_members m where m.family_id = f.id);
  return true;
end $$;

-- ─── Zajednički plan ────────────────────────────────────────────────────────

-- Najbolji važeći plan OSTALIH članova obitelji. Vlastiti plan čita postojeći kod.
create function public.family_plan_for_user(p_user_id uuid)
returns table (plan_type text, pro_expires_at timestamptz)
language sql stable security definer set search_path = pg_catalog as $$
  select p.plan_type::text, p.pro_expires_at::timestamptz
  from public.family_members me
  join public.family_members o on o.family_id = me.family_id and o.user_id <> me.user_id
  join public.profiles p on p.id = o.user_id
  where me.user_id = p_user_id
    and p.plan_type in ('starter', 'standard', 'pro', 'pro_god')
    and (p.pro_expires_at is null or p.pro_expires_at > now())
  order by (p.plan_type in ('pro', 'pro_god')) desc, p.pro_expires_at desc nulls first
  limit 1
$$;

create function public.get_my_family_plan()
returns table (plan_type text, pro_expires_at timestamptz)
language sql stable security definer set search_path = pg_catalog as $$
  select * from public.family_plan_for_user(auth.uid())
$$;

-- Za cron: svi članovi kojima Pro dolazi od drugog člana obitelji.
create function public.family_pro_user_ids() returns setof uuid
language sql stable security definer set search_path = pg_catalog as $$
  select m.user_id
  from public.family_members m
  cross join lateral public.family_plan_for_user(m.user_id) p
  where p.plan_type in ('pro', 'pro_god')
$$;

-- ─── Ovlasti ────────────────────────────────────────────────────────────────

-- Interne funkcije primaju tuđi id, pa ih klijent ne smije zvati.
revoke all on function public.family_display_name(uuid)   from public, anon, authenticated;
revoke all on function public.family_token_hash(text)     from public, anon, authenticated;
revoke all on function public.family_invite_parents(uuid) from public, anon, authenticated;
revoke all on function public.family_plan_for_user(uuid)  from public, anon, authenticated;
revoke all on function public.family_pro_user_ids()       from public, anon, authenticated;
grant execute on function public.family_plan_for_user(uuid) to service_role;
grant execute on function public.family_pro_user_ids()      to service_role;

revoke all on function public.set_account_role(text)               from public, anon;
revoke all on function public.create_family_invite()               from public, anon;
revoke all on function public.preview_family_invite(text)          from public, anon;
revoke all on function public.respond_to_family_invite(text, text) from public, anon;
revoke all on function public.cancel_family_invite(uuid)           from public, anon;
revoke all on function public.get_my_family()                      from public, anon;
revoke all on function public.remove_family_member(uuid)           from public, anon;
revoke all on function public.get_my_family_plan()                 from public, anon;

grant execute on function public.set_account_role(text)               to authenticated;
grant execute on function public.create_family_invite()               to authenticated;
grant execute on function public.preview_family_invite(text)          to authenticated;
grant execute on function public.respond_to_family_invite(text, text) to authenticated;
grant execute on function public.cancel_family_invite(uuid)           to authenticated;
grant execute on function public.get_my_family()                      to authenticated;
grant execute on function public.remove_family_member(uuid)           to authenticated;
grant execute on function public.get_my_family_plan()                 to authenticated;

commit;
