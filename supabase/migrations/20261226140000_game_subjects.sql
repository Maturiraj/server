-- Igra dobiva sve predmete, ne samo hrvatski. Popis mora biti isti kao GAME_SUBJECTS u
-- modulu game (lib/game-mode/types.ts). Primijeni prije objave te verzije igre.
begin;

do $$
declare
  v_table regclass;
  v_name  text;
begin
  foreach v_table in array array['public.game_sessions', 'public.learning_attempt_events', 'public.user_concept_mastery']::regclass[] loop
    -- Samo ograničenja koja se odnose isključivo na subject_id, bez obzira na naziv.
    for v_name in
      select c.conname from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attname = 'subject_id'
      where c.conrelid = v_table and c.contype = 'c' and c.conkey = array[a.attnum]
    loop
      execute format('alter table %s drop constraint %I', v_table, v_name);
    end loop;
    execute format(
      'alter table %s add constraint %I check (subject_id in (''hrv'', ''mat'', ''eng'', ''pov'', ''geo'', ''bio'', ''kem'', ''fiz'', ''soc'', ''psi'', ''pig'', ''fil'', ''inf'', ''eti'', ''vje'', ''gla''))',
      v_table, (select relname from pg_class where oid = v_table) || '_subject_id_check');
  end loop;
end $$;

commit;
