-- Admin panel (/admin). Who is an admin comes from ADMIN_EMAILS, not the database, so a database edit alone
-- can't make someone an admin. All tables here are server-only (RLS on, no policies).

-- Sign-up mode: 'open' (anyone with a verified Google account) or 'invite' (only emails on access_list).
create table app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
insert into app_settings (key, value) values ('signup_mode', '"open"');

-- Emails allowed to sign up while sign-up is invite-only. Lower-case.
create table access_list (
  email text primary key check (email = lower(email)),
  note text,
  added_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

-- Suspended accounts can't sign in; suspending also ends their sessions and unpairs their sync devices.
create table user_status (
  user_id uuid primary key references auth.users(id) on delete cascade,
  suspended_at timestamptz,
  suspended_reason text,
  suspended_by uuid references auth.users(id) on delete set null
);

-- Everything done in /admin. target_email is kept as text so the record survives the account's deletion.
create table admin_audit (
  id bigint generated always as identity primary key,
  admin_id uuid references auth.users(id) on delete set null,
  admin_email text,
  action text not null,
  target_email text,
  detail jsonb,
  at timestamptz not null default now()
);
create index on admin_audit (at desc);

alter table app_settings enable row level security;
alter table access_list enable row level security;
alter table user_status enable row level security;
alter table admin_audit enable row level security;
