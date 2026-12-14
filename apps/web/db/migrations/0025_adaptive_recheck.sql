-- Adaptive re-check cadence. Count consecutive re-checks of a profile that found no field change; recheck.ts
-- then widens the re-check interval for profiles that never move (the "everyone" tier) so the daily budget goes
-- to profiles that actually change. Reset to 0 whenever a change is detected (see applyProfileResult in lib/linkedin.ts).
alter table contact_profiles add column if not exists unchanged_rechecks int not null default 0;
