-- Module override inheritance is migrated lazily by the shared sanitizer.
-- This migration marks existing workspace rows as compatible with schema v5;
-- legacy flat visual values are converted to explicit nullable overrides when
-- they are read and written by the workspace API.
update public.user_workspace_preferences
set schema_version = 5
where schema_version is null or schema_version < 5
