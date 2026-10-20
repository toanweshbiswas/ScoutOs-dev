-- Initial schema: see mesh/replica/schema.sql (design) and architecture.md.
-- Mesh rebuild: LinkedIn + enrichment + news + scoring
-- Postgres (Supabase). Owner column: user_id on everything. Access: RLS (user_id = auth.uid()),
-- plus server-only tables written by cron/service role. Times are timestamptz (UTC).


-- ───────────────────────── contacts & identifiers ─────────────────────────

create table contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  archived_at timestamptz,
  merged_into_id uuid references contacts(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on contacts (user_id) where archived_at is null and merged_into_id is null;
create index on contacts (merged_into_id);

-- One row per normalised identifier (Mesh "lookup"): email, phone, linkedin slug, x handle, url.
create table lookups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null check (type in ('email','phone','linkedin','x','instagram','facebook','website','name')),
  value text not null,            -- as shown
  match_key text not null,        -- normalised: lowercased email, E.164 phone, linkedin slug
  linkedin_member_id text,        -- numeric id from urn:li:member:<n>, stable across slug changes
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, type, match_key)
);
create index on lookups (user_id, linkedin_member_id) where linkedin_member_id is not null;

create table contact_lookups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  lookup_id uuid not null references lookups(id) on delete cascade,
  source text not null check (source in ('linkedin_ext','linkedin_csv','manual','enrichment','gmail','calendar','merge')),
  is_primary boolean not null default false,
  label text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (lookup_id)              -- an identifier belongs to exactly one contact
);
create index on contact_lookups (contact_id);
create index on contact_lookups (user_id);

-- ───────────────────────── enrichment ─────────────────────────

-- One row per field per source per identifier. Higher priority wins when the profile is rebuilt.
-- Lists (experience, education, websites) use ordinal + composite_key (e.g. company|role|start).
create table lookup_enrichment (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  lookup_id uuid not null references lookups(id) on delete cascade,
  field_name text not null,       -- first_name, headline, location, bio, experience, education, ...
  value jsonb not null,
  source text not null check (source in ('linkedin_ext','linkedin_csv','pdl','gravatar','manual')),
  priority int not null,          -- linkedin_ext 90, manual 100 (via overrides), pdl 50, csv 40, gravatar 10
  ordinal int not null default 0,
  composite_key text not null default '',
  fetched_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (lookup_id, field_name, source, composite_key)
);
create index on lookup_enrichment (user_id);

create table enrichment_changelog (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  lookup_id uuid references lookups(id) on delete set null,
  field_name text not null,
  source text not null,
  composite_key text not null default '',
  old_value jsonb,
  new_value jsonb,
  kind text not null check (kind in ('added','changed','removed')),
  is_notable boolean not null default false,  -- job change, new company, moved city -> feed card
  created_at timestamptz not null default now()
);
create index on enrichment_changelog (contact_id, created_at desc);
create index on enrichment_changelog (user_id, created_at desc) where is_notable;

create table contact_profile_overrides (
  user_id uuid not null references auth.users(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  field_name text not null,
  value jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (contact_id, field_name)
);
create index on contact_profile_overrides (user_id);

create table avatars (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  content_hash text not null,     -- sha256 of bytes, dedupes re-hosts
  storage_path text not null,
  blurhash text,
  source_url text,
  created_at timestamptz not null default now(),
  unique (user_id, content_hash)
);

-- Materialised from lookup_enrichment + overrides. Rebuilt by core/profile.ts, never edited directly.
create table contact_profiles (
  contact_id uuid primary key references contacts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  first_name text,
  last_name text,
  display_name text,
  headline text,
  location text,
  bio text,
  birthday date,
  work_history jsonb not null default '[]',
  education jsonb not null default '[]',
  websites jsonb not null default '[]',
  social_links jsonb not null default '[]',
  current_company text,           -- denormalised for news queries + search
  avatar_id uuid references avatars(id) on delete set null,
  field_sources jsonb not null default '{}',  -- {"headline":"linkedin_ext", ...} for S04 provenance
  linkedin_fetched_at timestamptz,
  linkedin_partial boolean not null default false,
  search tsvector generated always as (
    to_tsvector('simple', coalesce(display_name,'') || ' ' || coalesce(headline,'') || ' ' || coalesce(current_company,''))
  ) stored,
  updated_at timestamptz not null default now()
);
create index on contact_profiles (user_id);
create index on contact_profiles using gin (search);
create index on contact_profiles (user_id, linkedin_fetched_at nulls first);

-- ───────────────────────── LinkedIn via extension ─────────────────────────

create table extension_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique,  -- sha256 of the bearer token; plain token shown once at pairing
  label text,
  last_seen_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index on extension_devices (user_id);

create table linkedin_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  member_id text,                   -- the user's own LinkedIn member id (self contact)
  status text not null default 'disconnected'
    check (status in ('disconnected','connected','needs_auth','rate_limited','paused')),
  paused_until timestamptz,
  connections_total int,
  connections_fetched int not null default 0,
  last_connections_sync_at timestamptz,
  profiles_fetched_today int not null default 0,
  daily_cap int not null default 150,
  cap_day date,
  updated_at timestamptz not null default now()
  -- No cookies here. Ever. Session stays in the user's browser.
);

create table social_edges (
  user_id uuid not null references auth.users(id) on delete cascade,
  lookup_id uuid not null references lookups(id) on delete cascade,
  platform text not null check (platform in ('linkedin','x','instagram','facebook')),
  is_connection boolean not null default false,
  is_follower boolean not null default false,
  is_following boolean not null default false,
  connected_at timestamptz,
  follower_count int,
  updated_at timestamptz not null default now(),
  primary key (user_id, lookup_id, platform)
);
create index on social_edges (lookup_id);

create table refresh_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  lookup_id uuid not null references lookups(id) on delete cascade,
  reason text not null check (reason in ('user','stale','import')),
  status text not null default 'queued'
    check (status in ('queued','leased','done','failed','needs_auth','skipped')),
  leased_until timestamptz,
  attempts int not null default 0,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- one open job per contact; user-clicked refresh jumps the queue via reason ordering
create unique index on refresh_jobs (contact_id) where status in ('queued','leased');
create index on refresh_jobs (user_id, status, created_at);

create table social_posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  author_lookup_id uuid not null references lookups(id) on delete cascade,
  platform text not null,
  remote_id text not null,
  content text,
  url text,
  likes int, shares int, replies int,
  is_relevant boolean not null default false,  -- decided once at ingest (announcement-like)
  posted_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (user_id, platform, remote_id)
);
create index on social_posts (author_lookup_id, posted_at desc);
create index on social_posts (user_id, posted_at desc) where is_relevant;

-- ───────────────────────── news ─────────────────────────

create table news_articles (            -- shared across users: articles are public
  id uuid primary key default gen_random_uuid(),
  url text not null unique,
  title text not null,
  description text not null default '',
  source text not null,
  image_url text,
  published_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index on news_articles (published_at desc);

create table contact_news (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  article_id uuid not null references news_articles(id) on delete cascade,
  matched_on text not null,               -- 'name+org' | 'name' | 'mention'
  dismissed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (contact_id, article_id)
);
create index on contact_news (user_id, created_at desc);

create table contact_news_scans (
  contact_id uuid primary key references contacts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  query_hash text not null,               -- changes when name/company changes -> rescan from scratch
  scanned_through timestamptz not null,
  updated_at timestamptz not null default now()
);
create index on contact_news_scans (user_id, updated_at);

-- ───────────────────────── interactions & scoring ─────────────────────────

create table interactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  channel text not null check (channel in ('email','event','message','call','note')),
  occurred_at timestamptz not null,
  duration_minutes numeric,               -- calls and events
  source text not null check (source in ('manual','gmail','calendar','linkedin_ext')),
  external_id text,                       -- idempotency for synced sources
  created_at timestamptz not null default now(),
  unique (user_id, source, external_id)
);
create index on interactions (user_id, occurred_at desc);

create table interaction_participants (
  interaction_id uuid not null references interactions(id) on delete cascade,
  lookup_id uuid not null references lookups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text check (role in ('from','to','cc','attendee','organizer')),
  primary key (interaction_id, lookup_id)
);
create index on interaction_participants (lookup_id);

create table contact_statistics (
  contact_id uuid primary key references contacts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  email_count int not null default 0,
  event_count int not null default 0,
  message_days int not null default 0,
  call_count int not null default 0,
  total_minutes numeric not null default 0,
  first_interaction_at timestamptz,
  last_interaction_at timestamptz,
  next_event_at timestamptz,
  score real not null default 0,
  bucket text not null default 'none' check (bucket in ('inner','close','regular','distant','none')),
  updated_at timestamptz not null default now()
);
create index on contact_statistics (user_id, score desc);

create table reconnect_cadences (
  contact_id uuid primary key references contacts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  every_days int not null check (every_days between 1 and 730),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on reconnect_cadences (user_id);

-- ───────────────────────── RLS ─────────────────────────
-- Every user-owned table: select/insert/update/delete where user_id = auth.uid().
-- news_articles: select for authenticated, write only by service role (cron).
-- extension_devices.token_hash and refresh_jobs leasing go through route handlers with the service role.
do $$
declare t text;
begin
  foreach t in array array['contacts','lookups','contact_lookups','lookup_enrichment','enrichment_changelog',
    'contact_profile_overrides','avatars','contact_profiles','extension_devices','linkedin_accounts',
    'social_edges','refresh_jobs','social_posts','contact_news','contact_news_scans','interactions',
    'interaction_participants','contact_statistics','reconnect_cadences']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy own_rows on %I for all using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
  end loop;
end $$;

alter table news_articles enable row level security;
create policy read_articles on news_articles for select to authenticated using (true);

-- Slice additions: lease bookkeeping for the extension queue.
alter table linkedin_accounts add column last_lease_at timestamptz;
alter table linkedin_accounts add column consecutive_rate_limits int not null default 0;
alter table refresh_jobs add column device_id uuid references extension_devices(id) on delete set null;
alter table refresh_jobs add column finished_at timestamptz;
