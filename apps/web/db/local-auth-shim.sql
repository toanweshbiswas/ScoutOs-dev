-- Local development only (PGlite). Supabase provides the real `auth` schema.
create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text,
  phone text unique,
  raw_user_meta_data jsonb not null default '{}',
  raw_app_meta_data jsonb not null default '{}', -- Supabase has this (holds the sign-in provider); admin reads it
  last_sign_in_at timestamptz,                   -- Supabase has this; admin shows "last active"
  created_at timestamptz not null default now()
);
-- Existing self-host databases: add the two columns the admin panel needs if they're missing.
alter table auth.users add column if not exists raw_app_meta_data jsonb not null default '{}';
alter table auth.users add column if not exists last_sign_in_at timestamptz;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create role authenticated;
