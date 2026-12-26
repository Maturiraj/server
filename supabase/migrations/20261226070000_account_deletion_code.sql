-- Jednokratni kod za brisanje računa. Kod šalje i provjerava poslužitelj, a u bazi
-- je samo otisak s tajnim ključem. Vrijedi 10 minuta i pet pokušaja.
begin;

create table public.account_deletion_codes (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  code_hash    text,                                 -- null = iskorišten ili poništen
  expires_at   timestamptz not null,
  attempts     smallint not null default 0,
  sent_at      timestamptz not null default now(),
  sent_today   smallint not null default 1,
  window_start timestamptz not null default now()
);
alter table public.account_deletion_codes enable row level security;
revoke all on public.account_deletion_codes from public, anon, authenticated, service_role;

-- true: pošalji kod; false: novi kod tek nakon minute, najviše pet u 24 sata.
create function public.issue_account_deletion_code(p_user_id uuid, p_code_hash text) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  insert into public.account_deletion_codes as c (user_id, code_hash, expires_at)
  values (p_user_id, p_code_hash, now() + interval '10 minutes')
  on conflict (user_id) do update
    set code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, sent_at = now(),
        sent_today = case when c.window_start <= now() - interval '1 day' then 1 else c.sent_today + 1 end,
        window_start = case when c.window_start <= now() - interval '1 day' then now() else c.window_start end
    where c.sent_at <= now() - interval '1 minute'
      and (c.sent_today < 5 or c.window_start <= now() - interval '1 day');
  return found;
end $$;

-- 'ok' troši kod. 'wrong' broji pokušaj. 'invalid': nema važećeg koda, traži novi.
create function public.use_account_deletion_code(p_user_id uuid, p_code_hash text) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_code public.account_deletion_codes%rowtype;
begin
  select c.* into v_code from public.account_deletion_codes c where c.user_id = p_user_id for update;
  if not found or v_code.code_hash is null or v_code.expires_at <= now() or v_code.attempts >= 5 then
    return 'invalid';
  end if;
  if v_code.code_hash is distinct from p_code_hash then
    update public.account_deletion_codes c set attempts = c.attempts + 1 where c.user_id = p_user_id;
    return case when v_code.attempts + 1 >= 5 then 'invalid' else 'wrong' end;
  end if;
  update public.account_deletion_codes c set code_hash = null where c.user_id = p_user_id;
  return 'ok';
end $$;

revoke all on function public.issue_account_deletion_code(uuid, text) from public, anon, authenticated;
revoke all on function public.use_account_deletion_code(uuid, text) from public, anon, authenticated;
grant execute on function public.issue_account_deletion_code(uuid, text) to service_role;
grant execute on function public.use_account_deletion_code(uuid, text) to service_role;

commit;
