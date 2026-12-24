-- =====================================================================
-- Cloud Assignment Portal — Supabase setup
-- Run this whole file once in: Supabase Dashboard -> SQL Editor -> Run
-- It is safe to re-run: tables use IF NOT EXISTS and policies are
-- dropped/recreated.
--
-- What it creates:
--   * profiles     (one row per auth user, with student/teacher role)
--   * assignments  (created by teachers)
--   * submissions  (one per student per assignment; file metadata only,
--                   including storage_provider: 's3' or 'supabase')
--   * private Storage bucket "assignment-files" (fallback file storage;
--     the primary option is a private AWS S3 bucket — see README-AWS-S3.md)
--   * Row Level Security (RLS) policies + storage policies
--   * a trigger that auto-creates a profile when a user signs up
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null default '',
  full_name text not null default '',
  role text not null default 'student' check (role in ('student', 'teacher')),
  created_at timestamptz not null default now()
);

create table if not exists public.assignments (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(trim(title)) > 0),
  subject text not null check (char_length(trim(subject)) > 0),
  description text not null default '',
  deadline timestamptz not null,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.submissions (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.assignments (id) on delete cascade,
  student_id uuid not null references public.profiles (id) on delete cascade,
  file_name text not null,
  file_path text not null,               -- S3 object key, or path inside the Supabase bucket
  storage_provider text not null default 'supabase'
    check (storage_provider in ('supabase', 's3')),
  file_size bigint not null check (file_size > 0 and file_size <= 10485760), -- max 10 MB
  file_type text not null default '',
  status text not null default 'submitted'
    check (status in ('submitted', 'graded', 'needs_resubmission')),
  marks numeric(5, 2) check (marks is null or (marks >= 0 and marks <= 100)),
  feedback text not null default '',
  submitted_at timestamptz not null default now(),
  graded_at timestamptz,
  updated_at timestamptz not null default now(),
  -- One submission per student per assignment (resubmission updates it)
  unique (assignment_id, student_id)
);

create index if not exists assignments_deadline_idx
  on public.assignments (deadline);
create index if not exists submissions_assignment_idx
  on public.submissions (assignment_id);
create index if not exists submissions_student_idx
  on public.submissions (student_id);

-- For databases created by an older version of this file: add the
-- storage_provider column and its check constraint if missing.
-- (Same statements as supabase-s3-migration.sql; safe to re-run.)
alter table public.submissions
  add column if not exists storage_provider text not null default 'supabase';

update public.submissions
set storage_provider = 'supabase'
where storage_provider is null or storage_provider = '';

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

-- ---------------------------------------------------------------------
-- Helper functions (SECURITY DEFINER so RLS policies can check roles
-- without recursively querying profiles under RLS)
-- ---------------------------------------------------------------------

create or replace function public.is_teacher()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'teacher'
  );
$$;

create or replace function public.is_student()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'student'
  );
$$;

grant execute on function public.is_teacher() to authenticated;
grant execute on function public.is_student() to authenticated;

-- ---------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------

-- Auto-create a profile row when a new auth user signs up.
-- full_name and role come from the sign-up metadata sent by the app.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name, role)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), split_part(coalesce(new.email, 'user'), '@', 1)),
    case when lower(coalesce(new.email, '')) = 'hira@gmail.com' then 'teacher' else 'student' end
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Keep updated_at fresh.
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists assignments_touch_updated_at on public.assignments;
create trigger assignments_touch_updated_at
  before update on public.assignments
  for each row execute function public.touch_updated_at();

drop trigger if exists submissions_touch_updated_at on public.submissions;
create trigger submissions_touch_updated_at
  before update on public.submissions
  for each row execute function public.touch_updated_at();

-- Protect grading fields: when a student inserts/resubmits, marks and
-- feedback are always reset, so a student cannot give themselves marks
-- even by calling the API directly. When a teacher grades, graded_at
-- is stamped automatically.
create or replace function public.protect_submission_grading()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.is_teacher() then
    if new.status = 'graded' then
      new.graded_at = now();
    end if;
  else
    new.marks = null;
    new.feedback = '';
    new.status = 'submitted';
    new.graded_at = null;
  end if;
  return new;
end;
$$;

drop trigger if exists submissions_protect_grading on public.submissions;
create trigger submissions_protect_grading
  before insert or update on public.submissions
  for each row execute function public.protect_submission_grading();

-- Only the administrator (SQL Editor / service role, where auth.uid() is
-- null) may change a profile role. Signed-in users cannot promote
-- themselves to teacher. The single teacher account is hira@gmail.com.
create or replace function public.protect_profile_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and new.role is distinct from old.role then
    new.role = old.role;
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_protect_role on public.profiles;
create trigger profiles_protect_role
  before update on public.profiles
  for each row execute function public.protect_profile_role();

-- ---------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.assignments enable row level security;
alter table public.submissions enable row level security;

grant select, insert, update, delete on public.profiles to authenticated;
grant select, insert, update, delete on public.assignments to authenticated;
grant select, insert, update, delete on public.submissions to authenticated;

-- Profiles -------------------------------------------------------------
-- Class-demo simplification: any signed-in user can read profiles
-- (needed so the teacher can see student names/emails). In a real
-- system you would restrict this, e.g. teachers see all, students
-- see only themselves.
drop policy if exists "profiles_select_authenticated" on public.profiles;
create policy "profiles_select_authenticated"
  on public.profiles for select
  to authenticated
  using (true);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
  on public.profiles for insert
  to authenticated
  with check (id = auth.uid());

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- Assignments ----------------------------------------------------------
-- Every signed-in user can read assignments; only teachers create
-- them, and a teacher can edit/delete only their own assignments.
drop policy if exists "assignments_select_authenticated" on public.assignments;
create policy "assignments_select_authenticated"
  on public.assignments for select
  to authenticated
  using (true);

drop policy if exists "assignments_insert_teacher" on public.assignments;
create policy "assignments_insert_teacher"
  on public.assignments for insert
  to authenticated
  with check (public.is_teacher() and created_by = auth.uid());

drop policy if exists "assignments_update_own_teacher" on public.assignments;
create policy "assignments_update_own_teacher"
  on public.assignments for update
  to authenticated
  using (public.is_teacher() and created_by = auth.uid())
  with check (public.is_teacher() and created_by = auth.uid());

drop policy if exists "assignments_delete_own_teacher" on public.assignments;
drop policy if exists "assignments_delete_teacher" on public.assignments;
create policy "assignments_delete_teacher"
  on public.assignments for delete
  to authenticated
  using (public.is_teacher());

-- Submissions ----------------------------------------------------------
-- Students see only their own submissions; teachers see all.
-- Students insert/update only their own rows (resubmission).
-- Teachers update rows to grade them.
drop policy if exists "submissions_select_own_or_teacher" on public.submissions;
create policy "submissions_select_own_or_teacher"
  on public.submissions for select
  to authenticated
  using (student_id = auth.uid() or public.is_teacher());

drop policy if exists "submissions_insert_student_own" on public.submissions;
create policy "submissions_insert_student_own"
  on public.submissions for insert
  to authenticated
  with check (public.is_student() and student_id = auth.uid());

drop policy if exists "submissions_update_own_or_teacher" on public.submissions;
create policy "submissions_update_own_or_teacher"
  on public.submissions for update
  to authenticated
  using (student_id = auth.uid() or public.is_teacher())
  with check (student_id = auth.uid() or public.is_teacher());

drop policy if exists "submissions_delete_own_or_teacher" on public.submissions;
create policy "submissions_delete_own_or_teacher"
  on public.submissions for delete
  to authenticated
  using (student_id = auth.uid() or public.is_teacher());

-- ---------------------------------------------------------------------
-- Storage bucket (private) + storage policies — FALLBACK storage.
-- The primary file storage is AWS S3 (see README-AWS-S3.md); this
-- bucket is used when STORAGE_PROVIDER is "supabase" in config.js.
-- File path convention used by the app in Supabase Storage:
--   <student_user_id>/<assignment_id>/<timestamp>-<file_name>
-- so the first folder is always the owner's user id.
-- In AWS S3 the key convention is:
--   submissions/<student_user_id>/<assignment_id>/<timestamp>-<file_name>
-- ---------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'assignment-files',
  'assignment-files',
  false,        -- private: downloads need a signed URL
  10485760,     -- 10 MB
  array[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'image/png',
    'image/jpeg',
    'image/jpg',
    'image/webp',
    'image/gif'
  ]
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Read: the file owner, or any teacher (for grading downloads).
drop policy if exists "assignment_files_select_own_or_teacher" on storage.objects;
create policy "assignment_files_select_own_or_teacher"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'assignment-files'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or public.is_teacher()
    )
  );

-- Upload: students only, into their own folder.
drop policy if exists "assignment_files_insert_student_own_folder" on storage.objects;
create policy "assignment_files_insert_student_own_folder"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'assignment-files'
    and public.is_student()
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Update/replace: file owner only, staying in their own folder.
drop policy if exists "assignment_files_update_own" on storage.objects;
create policy "assignment_files_update_own"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'assignment-files'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'assignment-files'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Delete: file owner (cleanup after resubmission) or a teacher.
drop policy if exists "assignment_files_delete_own_or_teacher" on storage.objects;
create policy "assignment_files_delete_own_or_teacher"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'assignment-files'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or public.is_teacher()
    )
  );

-- =====================================================================
-- Done. Next steps are in README.md and README-AWS-S3.md (turn off
-- email confirmation for the class demo, copy Project URL +
-- anon/publishable key to config.js, create the private AWS S3
-- bucket + IAM user, deploy on Vercel with the AWS environment
-- variables, create teacher/student accounts, and test end to end).
-- =====================================================================
