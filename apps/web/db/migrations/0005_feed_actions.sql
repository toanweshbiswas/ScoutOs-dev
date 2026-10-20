-- What the "Connection Signals" UI lets you do with people and feed items.

-- Star a person (the Starred group).
alter table contacts add column starred_at timestamptz;
create index on contacts (user_id) where starred_at is not null;

-- Free-text notes on a person's timeline.
create table contact_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  body text not null check (length(body) between 1 and 10000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on contact_notes (contact_id, created_at desc);
create index on contact_notes (user_id);

-- "Remind me to check in" on a date.
create table reminders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  due_at timestamptz not null,
  done_at timestamptz,
  created_at timestamptz not null default now()
);
create index on reminders (user_id, due_at) where done_at is null;
create unique index on reminders (contact_id) where done_at is null; -- one open reminder per person

-- Feed items marked done. Keys are stable ids built by the feed (person + refresh, or a day of new connections).
create table feed_item_state (
  user_id uuid not null references auth.users(id) on delete cascade,
  key text not null,
  done_at timestamptz not null default now(),
  primary key (user_id, key)
);

-- The user's own pause switch for LinkedIn fetching (separate from LinkedIn's rate-limit pause).
alter table linkedin_accounts add column user_paused boolean not null default false;

alter table contact_notes enable row level security;
create policy own_rows on contact_notes for all using (user_id = auth.uid()) with check (user_id = auth.uid());
alter table reminders enable row level security;
create policy own_rows on reminders for all using (user_id = auth.uid()) with check (user_id = auth.uid());
alter table feed_item_state enable row level security;
create policy own_rows on feed_item_state for all using (user_id = auth.uid()) with check (user_id = auth.uid());
