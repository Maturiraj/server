-- Backfill the global appearance envelope for existing workspace preferences.
-- The JSONB model stays backwards-compatible with older Theme Studio records.
update public.user_workspace_preferences
set
  global_config = jsonb_set(
    coalesce(global_config, '{}'::jsonb),
    '{appearance}',
    '{"colorMode":"dark","theme":"aurora","font":"modern","density":"balanced","shape":"soft","motion":"cinematic","reducedMotion":false,"textScale":"normal","contrast":"standard"}'::jsonb,
    true
  ),
  schema_version = greatest(coalesce(schema_version, 1), 3),
  updated_at = now()
where not (coalesce(global_config, '{}'::jsonb) ? 'appearance')
