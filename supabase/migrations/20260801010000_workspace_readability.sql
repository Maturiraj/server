-- Extend the appearance envelope for readability and accessibility controls.
update public.user_workspace_preferences
set
  global_config = jsonb_set(
    coalesce(global_config, '{}'::jsonb),
    '{appearance}',
    coalesce(global_config->'appearance', '{}'::jsonb) || '{"textWeight":"normal","lineHeight":"balanced","letterSpacing":"normal","contentWidth":"comfortable","colorSafe":false,"underlineLinks":false}'::jsonb,
    true
  ),
  schema_version = greatest(coalesce(schema_version, 1), 4),
  updated_at = now()
