-- Which LinkedIn account each device is signed in as, and which account the workspace syncs.
-- A device signed in as a different LinkedIn account gets no work, so two accounts never mix.
alter table extension_devices add column linkedin_member_id text;
alter table extension_devices add column linkedin_slug text;
alter table extension_devices add column linkedin_name text;
alter table extension_devices add column linkedin_seen_at timestamptz;

alter table linkedin_accounts add column bound_member_id text;
alter table linkedin_accounts add column bound_slug text;
alter table linkedin_accounts add column bound_name text;
alter table linkedin_accounts add column bound_at timestamptz;

-- Devices that re-paired on every page load (an old extension build) left many unused rows behind.
update extension_devices set revoked_at = now()
 where revoked_at is null and (last_seen_at is null or last_seen_at < now() - interval '2 hours')
   and id not in (select distinct on (user_id, label) id from extension_devices
                   where revoked_at is null order by user_id, label, last_seen_at desc nulls last);
