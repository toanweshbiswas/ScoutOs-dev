-- Scheduled re-checks: profiles are fetched again every few weeks so job and headline changes reach the feed.
-- Jobs get a numeric priority so a starred person's re-check can go ahead of a stranger's first fetch.
alter table refresh_jobs add column priority int not null default 0;
update refresh_jobs set priority = case reason when 'user' then 100 when 'import' then 50 else 30 end
 where status in ('queued', 'leased');
create index on refresh_jobs (user_id, status, priority desc, created_at);

-- When the planner last looked for profiles due a re-check (it runs at most hourly, from the lease).
alter table linkedin_accounts add column last_recheck_plan_at timestamptz;
