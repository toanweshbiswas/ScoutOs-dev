-- When a page of connections last saved. With connections_sync_started_at it tells a running import from a
-- stuck one (pages requested all day, none saved), which the admin panel flags.
alter table linkedin_accounts add column last_connections_page_at timestamptz;
