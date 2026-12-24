-- =====================================================================
-- Cloud Assignment Portal — AWS S3 migration
-- Run this in Supabase Dashboard -> SQL Editor if you already ran an
-- older supabase-setup.sql before AWS S3 support was added.
-- It is idempotent: safe to run more than once.
--
-- New installs do not need this file separately, because the current
-- supabase-setup.sql already includes the storage_provider column.
-- =====================================================================

alter table public.submissions
  add column if not exists storage_provider text not null default 'supabase';

-- Backfill any legacy rows that somehow have no provider recorded.
update public.submissions
set storage_provider = 'supabase'
where storage_provider is null or storage_provider = '';

-- Only the two supported providers may be recorded:
--   's3'       -> file_path is an object key in the private AWS S3 bucket
--   'supabase' -> file_path is a path in the Supabase Storage bucket
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'submissions_storage_provider_check'
      and conrelid = 'public.submissions'::regclass
  ) then
    alter table public.submissions
      add constraint submissions_storage_provider_check
      check (storage_provider in ('supabase', 's3'));
  end if;
end
$$;

comment on column public.submissions.storage_provider is
  'Where the submitted file lives: s3 (AWS S3 object key in file_path) or supabase (Supabase Storage path in file_path).';
