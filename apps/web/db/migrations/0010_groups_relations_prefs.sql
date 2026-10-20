-- Groups, related people, duplicate review, the Ask history and per-user preferences.

-- Your own groups (Starred and Founder watch are built in). A group can carry a reconnect rhythm that
-- applies to everyone in it, like a person's own "keep in touch".
create table contact_groups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  color text not null default 'grey' check (color in
    ('amber','orange','red','pink','lilac','periwinkle','sky','blue','slate','teal','green','emerald','grey','graphite','charcoal')),
  cadence_days int check (cadence_days between 1 and 730), -- null = no reconnect reminders
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on contact_groups (user_id, created_at);

create table contact_group_members (
  group_id uuid not null references contact_groups(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (group_id, contact_id)
);
create index on contact_group_members (contact_id);
create index on contact_group_members (user_id);

-- "Related people" on a person: a symmetric link, stored once with the smaller id first.
create table contact_relations (
  user_id uuid not null references auth.users(id) on delete cascade,
  a_id uuid not null references contacts(id) on delete cascade,
  b_id uuid not null references contacts(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (a_id, b_id),
  check (a_id < b_id)
);
create index on contact_relations (b_id);
create index on contact_relations (user_id);

-- Possible duplicates you said aren't duplicates. key = the sorted contact ids, comma-joined.
create table duplicate_ignores (
  user_id uuid not null references auth.users(id) on delete cascade,
  key text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);

-- Questions asked on the Ask page and what came back.
create table ask_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  question text not null check (length(question) between 1 and 500),
  answer jsonb not null,
  created_at timestamptz not null default now()
);
create index on ask_history (user_id, created_at desc);

create table user_prefs (
  user_id uuid primary key references auth.users(id) on delete cascade,
  show_notes boolean not null default true,
  show_founder_watch boolean not null default true,
  reminder_time text not null default '08:00' check (reminder_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  updated_at timestamptz not null default now()
);

alter table contacts add column archived_reason text;
create index on contacts (user_id, archived_at) where archived_at is not null;

do $$
declare t text;
begin
  foreach t in array array['contact_groups','contact_group_members','contact_relations','duplicate_ignores','ask_history','user_prefs'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy own_rows on %I for all using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
  end loop;
end $$;

-- When you last acted on a "reconnect" suggestion for someone; restarts their rhythm.
alter table contacts add column last_reconnected_at timestamptz;
