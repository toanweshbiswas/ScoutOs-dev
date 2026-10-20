-- After "Switch LinkedIn account", the account you switched away from may not link itself again
-- (a device still signed in to it would otherwise re-import the same data straight away).
alter table linkedin_accounts add column rejected_member_id text;
alter table linkedin_accounts add column rejected_slug text;
