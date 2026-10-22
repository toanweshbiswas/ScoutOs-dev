-- Profile photos from an imported connections page are re-hosted after the page is saved, a few at a time,
-- instead of inside the import (40 downloads and uploads made one page take longer than a hosted request may).
-- source_url is LinkedIn's CDN link from the page; it expires, so these are worked off within hours.
create table pending_avatars (
  lookup_id uuid primary key references lookups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  source_url text not null,
  attempts int not null default 0,
  queued_at timestamptz not null default now()
);
create index on pending_avatars (user_id, queued_at);
alter table pending_avatars enable row level security; -- server only
