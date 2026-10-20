-- Sign-in sessions. The session cookie is a signed token naming one of these rows, so signing out (or
-- "sign out everywhere") revokes it on the server instead of only deleting the cookie in that browser.
create table user_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  last_seen_at timestamptz,
  client text                         -- 'web' or 'desktop'
);
create index on user_sessions (user_id);
alter table user_sessions enable row level security; -- server only
