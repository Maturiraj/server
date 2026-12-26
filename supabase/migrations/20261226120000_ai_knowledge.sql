-- Baza znanja AI profesora: izvori (gradivo i zadaci), provjereni odgovori i prijave grešaka.
-- Čita i piše samo poslužitelj. Učenikov tekst se ne sprema: question je opće pitanje iz pripreme.
begin;

-- Nizovi od tri uzastopne riječi: čuvaju red i blizinu riječi.
create function public.kb_shingles(p_key text) returns setof text
language sql immutable parallel safe set search_path = pg_catalog as $$
  select distinct x.w || ' ' || x.w2 || ' ' || x.w3
  from (select t.w, lead(t.w) over o as w2, lead(t.w, 2) over o as w3
        from unnest(string_to_array(p_key, ' ')) with ordinality t(w, i) window o as (order by t.i)) x
  where x.w3 is not null
$$;

create table public.kb_sources (
  id           text primary key check (id ~ '^[A-Za-z0-9_.,:-]{3,120}$'),
  kind         text not null check (kind in ('skripta', 'zadatak')),
  subject      text not null check (subject ~ '^[a-z]{2,12}$'),
  title        text not null check (length(title) between 1 and 200),
  url          text check (url ~ '^/[^/]'),
  body         text not null check (length(body) between 1 and 6000),
  exam_key     text,
  question_id  text,
  -- Tekst zadatka sveden na korijene riječi; po njemu se prepoznaje zadatak zalijepljen u razgovor.
  question_key text,
  question_weight double precision not null default 0,
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  active       boolean not null default true,
  updated_at   timestamptz not null default now(),
  search       tsvector not null generated always as (
    to_tsvector('simple'::regconfig, translate(lower(title || ' ' || body), 'čćžšđ', 'cczsd'))) stored,
  check (kind = 'skripta' or (exam_key is not null and question_id is not null and question_key is not null))
);
create index kb_sources_search_idx on public.kb_sources using gin (search) where active;
create index kb_sources_task_idx on public.kb_sources (subject, exam_key) where kind = 'zadatak';

-- Nizovi riječi svih zadataka. Težina je 1 / broj različitih zadataka s tim nizom, pa ustaljene
-- fraze ("koja je od navedenih tvrdnji") gotovo ništa ne znače.
create table public.kb_task_shingles (
  shingle   text not null,
  source_id text not null references public.kb_sources(id) on delete cascade,
  weight    double precision not null,
  primary key (shingle, source_id)
);
create index kb_task_shingles_source_idx on public.kb_task_shingles (source_id);

create table public.kb_answers (
  id           uuid primary key default gen_random_uuid(),
  subject      text not null check (subject ~ '^[a-z]{2,12}$'),
  -- Objašnjenje zadatka ima task_id, a opće pitanje question i question_key (strogi zapis pitanja).
  task_id      text references public.kb_sources(id),
  question     text check (length(question) between 3 and 300),
  question_key text check (length(question_key) between 1 and 300),
  answer       text not null check (length(answer) between 1 and 6000),
  state        text not null check (state in ('odbijeno', 'objavljeno', 'povuceno', 'zastarjelo')),
  writer       text not null,
  checker      text not null,
  agrees       boolean not null,
  calculation  text not null check (calculation in ('nije_potreban', 'potvrden', 'nepotvrden')),
  created_at   timestamptz not null default now(),
  check ((task_id is null) = (question is not null and question_key is not null)),
  -- Objavljuje se samo ono što je drugi model potvrdio, a račun potvrdio program.
  check (state <> 'objavljeno' or (agrees and writer <> checker and calculation <> 'nepotvrden'))
);
create unique index kb_answers_task_idx on public.kb_answers (task_id) where state = 'objavljeno' and task_id is not null;
create unique index kb_answers_question_idx on public.kb_answers (subject, question_key) where state = 'objavljeno' and task_id is null;

create table public.kb_answer_sources (
  answer_id    uuid not null references public.kb_answers(id) on delete cascade,
  source_id    text not null references public.kb_sources(id),
  content_hash text not null,
  primary key (answer_id, source_id)
);
create index kb_answer_sources_source_idx on public.kb_answer_sources (source_id);

create table public.kb_reports (
  answer_id  uuid not null references public.kb_answers(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (answer_id, user_id)
);
create index kb_reports_user_idx on public.kb_reports (user_id);

alter table public.kb_sources enable row level security;
alter table public.kb_task_shingles enable row level security;
alter table public.kb_answers enable row level security;
alter table public.kb_answer_sources enable row level security;
alter table public.kb_reports enable row level security;
revoke all on public.kb_sources, public.kb_task_shingles, public.kb_answers, public.kb_answer_sources, public.kb_reports from public, anon, authenticated, service_role;
grant select, insert, update on public.kb_sources to service_role;
grant select on public.kb_answers, public.kb_answer_sources, public.kb_reports to service_role;

-- Izmjene izvora idu jedna po jedna, inače bi se dva preračuna mogla međusobno blokirati.
create function public.kb_lock_sources() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform pg_advisory_xact_lock(hashtext('kb_index_tasks'));
  return null;
end $$;
create trigger trg_kb_sources_lock before insert or update or delete on public.kb_sources
  for each statement execute function public.kb_lock_sources();

-- Popis nizova računa se ispočetka jednom po naredbi koja dira zadatke (nekoliko sekundi),
-- pa sve zadatke treba uvesti jednom naredbom.
create function public.kb_index_tasks() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op = 'INSERT' then
    if not exists (select 1 from new_rows n where n.kind = 'zadatak') then return null; end if;
  elsif tg_op = 'DELETE' then
    if not exists (select 1 from old_rows o where o.kind = 'zadatak') then return null; end if;
  -- Promijenjena oznaka nema para, pa se i tada računa ispočetka.
  elsif not exists (select 1 from new_rows n full join old_rows o using (id)
      where (n.kind, n.active, n.question_key) is distinct from (o.kind, o.active, o.question_key)
        and 'zadatak' in (coalesce(n.kind, ''), coalesce(o.kind, ''))) then return null;
  end if;
  delete from public.kb_task_shingles;
  insert into public.kb_task_shingles (shingle, source_id, weight)
  with found as materialized (
    select s.shingle, k.id, k.question_key from public.kb_sources k, public.kb_shingles(k.question_key) s(shingle)
    where k.kind = 'zadatak' and k.active)
  select f.shingle, f.id, 1.0 / c.n
  from found f join (select x.shingle, count(distinct x.question_key) as n from found x group by x.shingle) c using (shingle);
  update public.kb_sources k set question_weight = coalesce(w.total, 0)
  from public.kb_sources o left join (select t.source_id, sum(t.weight) as total from public.kb_task_shingles t group by t.source_id) w on w.source_id = o.id
  where k.id = o.id and k.question_weight is distinct from coalesce(w.total, 0);
  return null;
end $$;
create trigger trg_kb_sources_index_insert after insert on public.kb_sources
  referencing new table as new_rows for each statement execute function public.kb_index_tasks();
create trigger trg_kb_sources_index_update after update on public.kb_sources
  referencing old table as old_rows new table as new_rows for each statement execute function public.kb_index_tasks();
create trigger trg_kb_sources_index_delete after delete on public.kb_sources
  referencing old table as old_rows for each statement execute function public.kb_index_tasks();

-- Promijenjen ili ugašen izvor odmah povlači odgovore koji se na njega oslanjaju.
create function public.kb_expire_answers() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update public.kb_answers a set state = 'zastarjelo'
  where a.state = 'objavljeno'
    and exists (select 1 from public.kb_answer_sources s where s.answer_id = a.id and s.source_id = new.id);
  return null;
end $$;
create trigger trg_kb_sources_expire after update on public.kb_sources
  for each row when (old.content_hash is distinct from new.content_hash or old.body is distinct from new.body or (old.active and not new.active))
  execute function public.kb_expire_answers();

-- Zadatak je otključan kad je poslužitelj potvrdio predaju ispita, ili odgovor na baš taj
-- zadatak u vježbi. Redak koji je upisao preglednik (verified = false) ne vrijedi.
create function public.kb_task_unlocked(p_user uuid, p_subject text, p_exam_key text, p_question_id text) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select exists (select 1 from public.sim_progress s
    where s.user_id = p_user and s.subject = p_subject and s.exam_key = p_exam_key and s.source = 'ispit' and s.verified
      -- Preskočen zadatak u vježbi nije odgovoren, iako u ishodima može pisati false.
      and (s.exam_mode or (coalesce(s.question_results ? p_question_id, false) and not s.unanswered ? p_question_id)))
$$;

create function public.kb_get_task(p_user uuid, p_task_id text)
returns table (status text, title text, url text, body text, answer_id uuid, answer text)
language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  t public.kb_sources%rowtype;
begin
  select * into t from public.kb_sources k where k.id = p_task_id and k.kind = 'zadatak' and k.active;
  if not found then
    return query select 'nepoznat', null::text, null::text, null::text, null::uuid, null::text;
  elsif not public.kb_task_unlocked(p_user, t.subject, t.exam_key, t.question_id) then
    return query select 'zakljucan', null::text, null::text, null::text, null::uuid, null::text;
  else
    return query select 'otkljucan', t.title, t.url, t.body, a.id, a.answer
      from (select 1) one left join public.kb_answers a on a.task_id = t.id and a.state = 'objavljeno';
  end if;
end $$;

-- Je li u nekom od tekstova zadatak koji učenik još nije predao. Prag je izmjeren na 5844
-- stvarna zadatka: 60 % težine nizova i 75 % brojeva. Zadatak bez dovoljno rijetkih nizova
-- ("Derivirajte funkciju f.") i prepričan zadatak ne prepoznaju se.
create function public.kb_mentions_locked_task(p_user uuid, p_message_keys text[]) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  with told as materialized (
    select distinct s.shingle from unnest(p_message_keys) k, public.kb_shingles(k) s(shingle)
  ), numbers as materialized (
    select coalesce(array_agg(distinct w), '{}') as said
    from unnest(p_message_keys) k, unnest(string_to_array(k, ' ')) w where w ~ '^[0-9]'
  ), hits as materialized (
    select i.source_id, i.shingle, i.weight from told t join public.kb_task_shingles i using (shingle)
  ), tasks as materialized (
    select k.id, h.weight / k.question_weight as score, public.kb_task_unlocked(p_user, k.subject, k.exam_key, k.question_id) as unlocked
    from (select x.source_id, sum(x.weight) as weight from hits x group by x.source_id) h
    join public.kb_sources k on k.id = h.source_id
    cross join lateral (
      select count(*) as needed, count(*) filter (where w = any (n.said)) as found
      from numbers n, (select distinct w from unnest(string_to_array(k.question_key, ' ')) w where w ~ '^[0-9]') d) d
    where k.question_weight >= 2 and h.weight >= 0.6 * k.question_weight - 1e-9 and d.found >= 0.75 * d.needed
  )
  select exists (select 1 from tasks t where not t.unlocked
    -- Predani zadatak objašnjava podudaranje samo ako pokriva svaki pogođeni niz zaključanoga:
    -- dugi zadaci iz različitih ispita znaju se razlikovati u jednom broju.
    and not exists (select 1 from tasks u where u.unlocked and u.score >= t.score - 1e-9
      and not exists (select 1 from hits a where a.source_id = t.id
        and not exists (select 1 from hits b where b.source_id = u.id and b.shingle = a.shingle))))
$$;

create function public.kb_get_answer(p_subject text, p_question_key text)
returns table (answer_id uuid, answer text)
language sql stable security definer set search_path = pg_catalog as $$
  select a.id, a.answer from public.kb_answers a
  where a.state = 'objavljeno' and a.task_id is null and a.subject = p_subject and a.question_key = p_question_key
$$;

create function public.kb_search(p_user uuid, p_subject text, p_query text, p_limit integer)
returns table (id text, title text, url text, body text)
language sql stable security definer set search_path = pg_catalog as $$
  select k.id, k.title, k.url, k.body
  from public.kb_sources k, to_tsquery('simple'::regconfig, p_query) q
  where k.active and k.search @@ q and (p_subject is null or k.subject = p_subject)
    and (k.kind = 'skripta' or public.kb_task_unlocked(p_user, k.subject, k.exam_key, k.question_id))
  order by ts_rank_cd(k.search, q, 1) desc, k.id
  limit least(greatest(coalesce(p_limit, 5), 1), 10)
$$;

-- Sprema ishod provjere. Objavljuje samo kad se sve slaže i kad su izvori isti kao pri provjeri.
create function public.kb_save_answer(
  p_subject text, p_task_id text, p_question text, p_question_key text, p_answer text,
  p_writer text, p_checker text, p_agrees boolean, p_calculation text, p_sources jsonb
) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_id uuid;
  v_state text := 'odbijeno';
  v_known integer;
begin
  if jsonb_typeof(p_sources) is distinct from 'object' then raise exception 'KB_SOURCES_INVALID' using errcode = '22023'; end if;
  -- Uvoz izvora i ova provjera čekaju jedno drugo, da se ne blokiraju. Ova brava ide prva, a
  -- spremanje i uvoz ne stavljati u istu transakciju.
  perform pg_advisory_xact_lock_shared(hashtext('kb_index_tasks'));
  -- Istodobna priprema istog odgovora: druga čeka i zamjenjuje prvu.
  perform pg_advisory_xact_lock(hashtext('kb_answer'), hashtext(coalesce(p_task_id, p_subject || ' ' || p_question_key)));
  -- Zaključava izvore, da se gradivo ne promijeni između provjere i objave.
  select count(*) into v_known from (
    select 1 from public.kb_sources k join jsonb_each_text(p_sources) s on s.key = k.id
    where k.active and k.content_hash = s.value
      -- Opći odgovor vidi svatko, pa ne smije nastati iz zadatka koji je nekome još zaključan.
      and (k.kind = 'skripta' or k.id = p_task_id) order by k.id for share of k) x;
  if p_agrees and p_writer <> p_checker and p_calculation <> 'nepotvrden'
     and v_known > 0 and v_known = (select count(*) from jsonb_object_keys(p_sources))
     and (p_task_id is null or p_sources ? p_task_id) then
    v_state := 'objavljeno';
    update public.kb_answers a set state = 'zastarjelo'
    where a.state = 'objavljeno' and (a.task_id = p_task_id
      or (p_task_id is null and a.task_id is null and a.subject = p_subject and a.question_key = p_question_key));
  end if;
  insert into public.kb_answers (subject, task_id, question, question_key, answer, state, writer, checker, agrees, calculation)
  values (p_subject, p_task_id, p_question, p_question_key, p_answer, v_state, p_writer, p_checker, p_agrees, p_calculation)
  returning id into v_id;
  insert into public.kb_answer_sources (answer_id, source_id, content_hash)
  select v_id, k.id, s.value from jsonb_each_text(p_sources) s join public.kb_sources k on k.id = s.key;
  return v_state;
end $$;

-- Tri prijave različitih učenika skrivaju odgovor do nove provjere.
create function public.kb_report_answer(p_user uuid, p_answer_id uuid) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform 1 from public.kb_answers a where a.id = p_answer_id and a.state = 'objavljeno' for update;
  if not found then return false; end if;
  insert into public.kb_reports (answer_id, user_id) values (p_answer_id, p_user) on conflict do nothing;
  if (select count(*) from public.kb_reports r where r.answer_id = p_answer_id) >= 3 then
    update public.kb_answers a set state = 'povuceno' where a.id = p_answer_id;
  end if;
  return true;
end $$;

-- Za administraciju: povlači odmah, a ruta provjerava ulogu.
create function public.kb_withdraw_answer(p_answer_id uuid) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update public.kb_answers a set state = 'povuceno' where a.id = p_answer_id and a.state = 'objavljeno';
  return found;
end $$;

revoke all on function public.kb_expire_answers(), public.kb_index_tasks(), public.kb_lock_sources(), public.kb_task_unlocked(uuid, text, text, text),
  public.kb_get_task(uuid, text), public.kb_mentions_locked_task(uuid, text[]), public.kb_get_answer(text, text),
  public.kb_search(uuid, text, text, integer),
  public.kb_save_answer(text, text, text, text, text, text, text, boolean, text, jsonb),
  public.kb_report_answer(uuid, uuid), public.kb_withdraw_answer(uuid), public.kb_shingles(text)
  from public, anon, authenticated, service_role;
grant execute on function public.kb_get_task(uuid, text), public.kb_mentions_locked_task(uuid, text[]), public.kb_shingles(text),
  public.kb_get_answer(text, text), public.kb_search(uuid, text, text, integer),
  public.kb_save_answer(text, text, text, text, text, text, text, boolean, text, jsonb),
  public.kb_report_answer(uuid, uuid), public.kb_withdraw_answer(uuid) to service_role;

commit;
