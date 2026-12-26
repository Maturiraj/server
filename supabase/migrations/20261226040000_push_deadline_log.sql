-- Jedan redak po poslanom podsjetniku. last_sent_at vrijedi za cijelu pretplatu,
-- pa je jedna uspjela obavijest blokirala ostale, a dva istodobna poziva slala su
-- istu obavijest dvaput. Redak se upisuje prije slanja i briše ako slanje padne.
begin;

create table if not exists public.push_deadline_log (
  subscription_id uuid not null references public.push_subscriptions(id) on delete cascade,
  studij_id       text not null,
  kind            text not null check (kind in ('prijava', 'ispit')),
  deadline        date not null,
  days_before     smallint not null,
  created_at      timestamptz not null default now(),
  primary key (subscription_id, studij_id, kind, deadline, days_before)
);
alter table public.push_deadline_log enable row level security;
revoke all on public.push_deadline_log from public, anon, authenticated;
grant select, insert, delete on public.push_deadline_log to service_role;

commit;
