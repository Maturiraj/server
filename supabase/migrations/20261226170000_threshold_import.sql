-- Uvoz pragova: vrijednost koje u izvoru nema ne mijenja postojeću. Prag se briše
-- samo izričitom radnjom administratora (clear_prag).
begin;

create or replace function public.apply_staging_row(p_staging_id bigint, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_row public.pragovi_staging%rowtype;
begin
  if not exists(select 1 from public.profiles where id = auth.uid() and role = 'admin') then
    raise exception 'Unauthorized';
  end if;

  select * into v_row from public.pragovi_staging where id = p_staging_id;
  if not found then raise exception 'Staging row not found'; end if;
  if v_row.studij_id is null then raise exception 'Cannot apply unmatched row — match studij_id first'; end if;
  if v_row.diff_status not in ('new', 'changed') then
    raise exception 'Row not applicable (status=%)', v_row.diff_status;
  end if;

  -- Izvor i potvrda opisuju prag, pa se mijenjaju samo kad uvoz donosi prag.
  insert into public.pragovi as p (studij_id, godina, prag, prijavljenih, upisanih, source, source_url, verified, last_verified_at, last_verified_by)
  values (v_row.studij_id, v_row.godina, v_row.prag, v_row.prijavljenih, v_row.upisanih, v_row.source, v_row.source_url,
    v_row.prag is not null, case when v_row.prag is not null then now() end, case when v_row.prag is not null then auth.uid() end)
  on conflict (studij_id, godina) do update set
    prag             = coalesce(excluded.prag, p.prag),
    prijavljenih     = coalesce(excluded.prijavljenih, p.prijavljenih),
    upisanih         = coalesce(excluded.upisanih, p.upisanih),
    source           = case when excluded.prag is null then p.source           else excluded.source           end,
    source_url       = case when excluded.prag is null then p.source_url       else excluded.source_url       end,
    verified         = case when excluded.prag is null then p.verified         else true                      end,
    last_verified_at = case when excluded.prag is null then p.last_verified_at else excluded.last_verified_at end,
    last_verified_by = case when excluded.prag is null then p.last_verified_by else excluded.last_verified_by end;

  update public.pragovi_staging set
    diff_status = 'applied', reviewed_by = auth.uid(), reviewed_at = now(), review_note = coalesce(p_note, review_note)
  where id = p_staging_id;

  return jsonb_build_object('success', true, 'studij_id', v_row.studij_id, 'godina', v_row.godina);
end $$;

-- Briše prag, a broj prijavljenih i upisanih ostavlja. Staru vrijednost i tko ju je
-- obrisao bilježi postojeći okidač u pragovi_audit. Vraća false ako praga nije bilo.
create or replace function public.clear_prag(p_studij_id text, p_godina integer)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists(select 1 from public.profiles where id = auth.uid() and role = 'admin') then
    raise exception 'Unauthorized';
  end if;
  update public.pragovi set prag = null, source = null, source_url = null, verified = false,
    last_verified_at = now(), last_verified_by = auth.uid()
  where studij_id = p_studij_id and godina = p_godina and prag is not null;
  return found;
end $$;
revoke all on function public.clear_prag(text, integer) from public, anon, authenticated, service_role;
grant execute on function public.clear_prag(text, integer) to authenticated;

commit;
