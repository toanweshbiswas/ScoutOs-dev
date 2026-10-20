-- Sign in with Google. The first Google sign-in creates the account (sign-up); later ones log in.
-- An existing account with the same verified email is linked, not duplicated.
create table user_identities (
  provider text not null check (provider in ('google')),
  subject text not null,              -- Google's stable user id ("sub")
  user_id uuid not null references auth.users(id) on delete cascade,
  email text,
  created_at timestamptz not null default now(),
  last_sign_in_at timestamptz not null default now(),
  primary key (provider, subject)
);
create index on user_identities (user_id);

-- The Mac app signs in through the system browser (Google refuses embedded windows) and gets back a
-- one-time code over sapienos://. The code only works with the secret the app generated for that attempt.
create table desktop_sign_in_codes (
  code_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  challenge text not null,            -- base64url(sha256(verifier)); the app proves it holds the verifier
  expires_at timestamptz not null,
  used_at timestamptz
);
create index on desktop_sign_in_codes (expires_at);

alter table user_identities enable row level security;
create policy own_rows on user_identities for select using (user_id = auth.uid());
alter table desktop_sign_in_codes enable row level security; -- server only
