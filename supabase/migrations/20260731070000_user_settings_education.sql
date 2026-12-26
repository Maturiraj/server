alter table public.user_settings
  add column if not exists education jsonb not null default '{}'::jsonb;
comment on column public.user_settings.education is
  'Canonical education registry references and controlled student profile options.'
