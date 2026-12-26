-- "Javi mi kad izlaze rang-liste": prijava emailom bez računa, po temama i uz
-- potvrdu adrese.
-- Klijent nema pristup tablicama. Poslužitelj radi kroz funkcije ispod, da se
-- granice i jednokratno slanje provode u jednoj naredbi.
begin;

-- requested_* je zadnji zahtjev, ostalo je ono što je osoba potvrdila klikom u
-- poruci. Tako nitko ne može tuđoj adresi promijeniti teme ni privolu.
create table public.rank_list_subscriptions (
  id                 uuid primary key default gen_random_uuid(),
  email              text not null unique check (email = lower(btrim(email)) and length(email) <= 254),
  requested_topics   text[] not null check (
    cardinality(requested_topics) > 0 and requested_topics <@ array['rang-liste', 'rezultati', 'prijemni', 'prijave']),
  requested_version  text not null,
  requested_at       timestamptz not null default now(),
  confirm_token_hash text not null unique,
  topics             text[],
  consent_version    text,
  consent_at         timestamptz,
  confirmed_at       timestamptz,
  check ((confirmed_at is null) = (topics is null) and (confirmed_at is null) = (consent_at is null))
);

-- Jedan redak po poslanoj obavijesti: isti događaj ne može otići dvaput.
create table public.rank_list_sends (
  subscription_id uuid not null references public.rank_list_subscriptions(id) on delete cascade,
  event           text not null,
  batch           uuid not null,
  started_at      timestamptz not null default now(),
  leased_until    timestamptz not null default now() + interval '10 minutes',
  sent_at         timestamptz, -- null = ishod još nije potvrđen
  uncertain       boolean not null default false, -- neki pokušaj je možda uspio
  primary key (subscription_id, event)
);
create index idx_rank_list_sends_open on public.rank_list_sends (event, batch) where sent_at is null;

-- Samo otisci mreže i emaila s tajnim ključem, najviše 7 dana.
create table public.rank_list_requests (
  ip_hash    text not null,
  email_hash text not null,
  mailed     boolean not null,
  created_at timestamptz not null default now()
);
create index idx_rank_list_requests on public.rank_list_requests (ip_hash, created_at);
create index idx_rank_list_requests_email on public.rank_list_requests (email_hash) where mailed;

alter table public.rank_list_subscriptions enable row level security;
alter table public.rank_list_sends enable row level security;
alter table public.rank_list_requests enable row level security;
revoke all on public.rank_list_subscriptions, public.rank_list_sends, public.rank_list_requests from public, anon, authenticated;
grant select, delete on public.rank_list_subscriptions to service_role;

-- 'send'    pošalji potvrdu
-- 'skip'    iste teme su već potvrđene, potvrda je poslana u zadnjih sat vremena ili
--           je adresa u zadnjih 7 dana već dobila tri potvrde
-- 'limited' previše zahtjeva
create function public.request_rank_list_subscription(
  p_email text, p_topics text[], p_version text, p_token_hash text, p_ip_hash text, p_email_hash text
) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_email  text := lower(btrim(p_email));
  v_topics text[] := array(select distinct t from unnest(p_topics) t order by t);
  v_send   boolean := false;
begin
  -- Redom, da istodobni zahtjevi ne prođu ispod granice.
  perform pg_advisory_xact_lock(hashtext('rank_list_subscriptions'));
  delete from public.rank_list_requests where created_at < now() - interval '7 days';
  delete from public.rank_list_subscriptions
   where (confirmed_at is null and requested_at < now() - interval '7 days')
      or confirmed_at < now() - interval '1 year';

  -- Škola dijeli jednu mrežu, zato 20 na sat. Ukupna granica štiti domenu
  -- pošiljatelja i broji samo stvarne poruke, da je prazni zahtjevi ne potroše.
  if (select count(*) from public.rank_list_requests r
       where r.ip_hash = p_ip_hash and r.created_at > now() - interval '1 hour') >= 20
     or (select count(*) from public.rank_list_requests r
          where r.mailed and r.created_at > now() - interval '1 day') >= 1000 then
    return 'limited';
  end if;

  if (select count(*) from public.rank_list_requests r where r.mailed and r.email_hash = p_email_hash) < 3 then
    insert into public.rank_list_subscriptions as s (email, requested_topics, requested_version, confirm_token_hash)
    values (v_email, v_topics, p_version, p_token_hash)
    on conflict (email) do update
      set requested_topics = excluded.requested_topics, requested_version = excluded.requested_version,
          requested_at = now(), confirm_token_hash = excluded.confirm_token_hash
      where s.requested_at <= now() - interval '1 hour' and s.topics is distinct from excluded.requested_topics;
    v_send := found;
  end if;
  insert into public.rank_list_requests (ip_hash, email_hash, mailed) values (p_ip_hash, p_email_hash, v_send);
  return case when v_send then 'send' else 'skip' end;
end $$;

-- Poruka nije otišla: dopusti novi pokušaj odmah.
create function public.reopen_rank_list_request(p_token_hash text) returns void
language sql security definer set search_path = pg_catalog as $$
  update public.rank_list_subscriptions s set requested_at = now() - interval '1 hour' where s.confirm_token_hash = p_token_hash
$$;

-- Vraća id prijave (za odjavu) ili null. Ponovljeni klik daje isti ishod.
create function public.confirm_rank_list_subscription(p_token_hash text) returns uuid
language sql security definer set search_path = pg_catalog as $$
  update public.rank_list_subscriptions s
     set topics = s.requested_topics, consent_version = s.requested_version,
         consent_at = s.requested_at, confirmed_at = now()
   where s.confirm_token_hash = p_token_hash and s.requested_at > now() - interval '7 days'
  returning s.id
$$;

-- waiting: još nisu ni pokušani; unfinished: ishod slanja nije potvrđen.
create function public.count_rank_list_waiting(p_event text, p_topic text, out waiting integer, out unfinished integer)
language sql stable security definer set search_path = pg_catalog as $$
  select count(*) filter (where x.event is null)::integer,
         count(*) filter (where x.event is not null and x.sent_at is null)::integer
    from public.rank_list_subscriptions s
    left join public.rank_list_sends x on x.subscription_id = s.id and x.event = p_event
   where p_topic = any (s.topics) or x.event is not null
$$;

-- Najprije skupina čiji ishod nije potvrđen: s istom oznakom i redoslijedom Resend
-- isti zahtjev 24 sata ne šalje ponovno. Zatim nova skupina.
create function public.claim_rank_list_batch(p_event text, p_topic text, p_limit integer)
returns table (batch uuid, id uuid, email text)
language plpgsql security definer set search_path = pg_catalog as $$
#variable_conflict use_column
declare
  v_batch uuid;
begin
  perform pg_advisory_xact_lock(hashtext('rank_list_sends'));
  select x.batch into v_batch from public.rank_list_sends x
   where x.event = p_event and x.sent_at is null and x.leased_until <= now()
     and x.started_at > now() - interval '23 hours'
   order by x.started_at limit 1;

  if v_batch is not null then
    -- Prethodni poziv je prekinut ili nije dobio odgovor.
    update public.rank_list_sends x set uncertain = true, leased_until = now() + interval '10 minutes' where x.batch = v_batch;
  else
    v_batch := gen_random_uuid();
    insert into public.rank_list_sends (subscription_id, event, batch)
    select s.id, p_event, v_batch from public.rank_list_subscriptions s
     where p_topic = any (s.topics)
       and not exists (select 1 from public.rank_list_sends x where x.subscription_id = s.id and x.event = p_event)
     order by s.id limit least(p_limit, 100);
  end if;
  return query
    select v_batch, s.id, s.email from public.rank_list_sends x
    join public.rank_list_subscriptions s on s.id = x.subscription_id
    where x.batch = v_batch order by s.id;
end $$;

-- Vraća konačan ishod. Odbijena skupina smije natrag u red samo ako nijedan raniji
-- pokušaj nije ostao nepoznat; inače je možda već poslana i čeka isti ključ.
create function public.settle_rank_list_batch(p_batch uuid, p_outcome text) returns text
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if p_outcome is null or p_outcome not in ('sent', 'rejected', 'unknown') then
    raise exception 'RANK_LIST_OUTCOME_INVALID';
  end if;
  if p_outcome = 'sent' then
    update public.rank_list_sends x set sent_at = now() where x.batch = p_batch;
    return 'sent';
  end if;
  if p_outcome = 'rejected' then
    delete from public.rank_list_sends x where x.batch = p_batch and x.sent_at is null and not x.uncertain;
    if found then return 'rejected'; end if;
  end if;
  -- Kratak zakup pušta ostale skupine naprijed prije novog pokušaja.
  update public.rank_list_sends x set uncertain = true, leased_until = now() + interval '1 minute' where x.batch = p_batch;
  return 'unknown';
end $$;

-- Prijava nije vezana uz račun, ali brisanje računa briše i nju.
create function public.delete_rank_list_subscription() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  delete from public.rank_list_subscriptions s where s.email = lower(btrim(old.email));
  return old;
end $$;
create trigger on_auth_user_deleted_rank_list
  before delete on auth.users
  for each row execute function public.delete_rank_list_subscription();

revoke all on function public.delete_rank_list_subscription() from public, anon, authenticated;
revoke all on function public.request_rank_list_subscription(text, text[], text, text, text, text) from public, anon, authenticated;
grant execute on function public.request_rank_list_subscription(text, text[], text, text, text, text) to service_role;
revoke all on function public.reopen_rank_list_request(text) from public, anon, authenticated;
grant execute on function public.reopen_rank_list_request(text) to service_role;
revoke all on function public.confirm_rank_list_subscription(text) from public, anon, authenticated;
grant execute on function public.confirm_rank_list_subscription(text) to service_role;
revoke all on function public.count_rank_list_waiting(text, text) from public, anon, authenticated;
grant execute on function public.count_rank_list_waiting(text, text) to service_role;
revoke all on function public.claim_rank_list_batch(text, text, integer) from public, anon, authenticated;
grant execute on function public.claim_rank_list_batch(text, text, integer) to service_role;
revoke all on function public.settle_rank_list_batch(uuid, text) from public, anon, authenticated;
grant execute on function public.settle_rank_list_batch(uuid, text) to service_role;

commit;
