-- Upis pretplate i plana u profilu kao jedna radnja.
--
-- Poslužitelj je dosad upisivao subscriptions pa zasebno računao
-- profiles.plan_type. Dva istodobna Stripe događaja za istog korisnika mogla su
-- profil ostaviti na planu koji je drugi događaj već ukinuo. Ovdje se redak
-- profila zaključa prije upisa, a plan se računa iz svih pretplata pod istim
-- zaključavanjem.
--
-- Stanje i dalje čita i provjerava poslužitelj iz Stripea; funkcije ne znaju je
-- li primljeno stanje najnovije.
--
-- Po korisniku i planu vrijedi najviše jedna aktivna pretplata: ona s najkasnijim
-- istekom. Ostale koje Stripe i dalje vodi kao aktivne imaju status held, a njihov
-- Stripe status čuva held_status, pa preuzimaju plan čim prva prestane. Čeka samo
-- redak sa statusom held: svaki drugi upis statusa poništava čekanje.
-- Ishod zato ne ovisi o redoslijedu kojim Stripe događaji stignu.
begin;

alter table public.subscriptions add column if not exists held_status text
  constraint subscriptions_held_status_check check (held_status in ('active', 'trialing'));

-- Najbolja aktivna pretplata: viši važeći plan, zatim kasniji istek (bez isteka
-- je najkasniji). Isto pravilo kao pickBestSubscription u modulu pretplate.
create or replace function public.refresh_profile_plan(p_user_id uuid)
returns table (plan_type text, pro_expires_at timestamptz)
language plpgsql security definer set search_path = pg_catalog as $$
#variable_conflict use_column
declare
  v_plan    text;
  v_expires timestamptz;
begin
  perform 1 from public.profiles p where p.id = p_user_id for update;
  if not found then raise exception 'BILLING_PROFILE_NOT_FOUND'; end if;

  -- Prvo se zatvara višak pretplata, tek zatim otvara odabrana: obratnim redom
  -- bi na trenutak postojale dvije aktivne.
  update public.subscriptions s set held_status = s.status, status = 'held'
  where s.user_id = p_user_id and s.status in ('active', 'trialing') and s.id <> (
    select b.id from public.subscriptions b
    where b.user_id = p_user_id and b.plan = s.plan and b.status in ('active', 'trialing', 'held')
    order by b.current_period_end desc nulls first, b.id limit 1);
  update public.subscriptions s set status = s.held_status, held_status = null
  where s.user_id = p_user_id and s.status = 'held' and s.id = (
    select b.id from public.subscriptions b
    where b.user_id = p_user_id and b.plan = s.plan and b.status in ('active', 'trialing', 'held')
    order by b.current_period_end desc nulls first, b.id limit 1);

  select s.plan, s.current_period_end into v_plan, v_expires
  from public.subscriptions s
  where s.user_id = p_user_id and s.status in ('active', 'trialing')
  order by
    case
      when s.current_period_end <= now() then 0
      when s.plan in ('pro', 'pro_god') then 2
      when s.plan in ('starter', 'standard') then 1
      else 0
    end desc,
    s.current_period_end desc nulls first,
    s.id
  limit 1;

  update public.profiles p set plan_type = v_plan, pro_expires_at = v_expires where p.id = p_user_id;
  return query select v_plan, v_expires;
end $$;

create or replace function public.apply_subscription_state(
  p_user_id uuid, p_subscription_id text, p_customer_id text,
  p_plan text, p_status text, p_period_end timestamptz
) returns table (plan_type text, pro_expires_at timestamptz)
language plpgsql security definer set search_path = pg_catalog as $$
#variable_conflict use_column
declare
  v_held text := case when p_status in ('active', 'trialing') then p_status end;
begin
  if p_user_id is null or nullif(p_subscription_id, '') is null
     or p_plan is null or p_plan not in ('starter', 'pro')
     or p_status is null or p_status not in ('active', 'trialing', 'past_due', 'incomplete', 'inactive') then
    raise exception 'BILLING_STATE_INVALID';
  end if;

  perform 1 from public.profiles p where p.id = p_user_id for update;
  if not found then raise exception 'BILLING_PROFILE_NOT_FOUND'; end if;

  -- Aktivna se upisuje kao pričuvna; refresh_profile_plan bira koja vrijedi.
  insert into public.subscriptions as s
    (user_id, plan, status, held_status, stripe_customer_id, stripe_subscription_id, current_period_end, updated_at)
  values (p_user_id, p_plan, case when v_held is null then p_status else 'held' end, v_held, p_customer_id, p_subscription_id, p_period_end, now())
  on conflict (stripe_subscription_id) do update
    set plan = excluded.plan, status = excluded.status, held_status = excluded.held_status,
        stripe_customer_id = excluded.stripe_customer_id,
        current_period_end = excluded.current_period_end, updated_at = excluded.updated_at
    where s.user_id = excluded.user_id;
  -- Pretplata ne prelazi drugom korisniku.
  if not found then raise exception 'BILLING_OWNER_MISMATCH'; end if;

  return query select * from public.refresh_profile_plan(p_user_id);
end $$;

-- Otkaz ne traži poznatu cijenu ni korisnika. Vraća false ako pretplate nema u bazi.
create or replace function public.deactivate_subscription(p_subscription_id text) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_user uuid;
begin
  select s.user_id into v_user from public.subscriptions s where s.stripe_subscription_id = p_subscription_id;
  if v_user is null then return false; end if;
  -- Isti redoslijed zaključavanja kao gore: profil pa pretplata.
  perform 1 from public.profiles p where p.id = v_user for update;
  if not found then raise exception 'BILLING_PROFILE_NOT_FOUND'; end if;

  update public.subscriptions s
     set status = 'inactive', held_status = null, current_period_end = now(), updated_at = now()
   where s.stripe_subscription_id = p_subscription_id;
  perform public.refresh_profile_plan(v_user);
  return true;
end $$;

revoke all on function public.refresh_profile_plan(uuid) from public, anon, authenticated, service_role;
revoke all on function public.apply_subscription_state(uuid, text, text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.deactivate_subscription(text) from public, anon, authenticated;
grant execute on function public.apply_subscription_state(uuid, text, text, text, text, timestamptz) to service_role;
grant execute on function public.deactivate_subscription(text) to service_role;

commit;
