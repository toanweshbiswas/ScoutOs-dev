-- Performance indexes for hot read paths. Additive and behavior-neutral.

-- The Home "new connections" feed filters social_edges by user_id + is_connection + connected_at range
-- (see lib/feed.ts), but the table only had an index on (lookup_id) — so every Home load scanned all of a
-- user's edges. This covers that query.
create index if not exists social_edges_user_connected_idx
  on social_edges (user_id, connected_at desc)
  where is_connection;

-- The run panel's "fetched today" query filters refresh_jobs by user_id + status='done' + finished_at >= dayStart;
-- no existing index carries finished_at, so it scanned every done job for the user.
create index if not exists refresh_jobs_user_finished_idx
  on refresh_jobs (user_id, finished_at desc)
  where status = 'done';
