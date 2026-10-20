-- Automatic LinkedIn connections sync: the extension pages through the user's connections list
-- (newest first) once a day and the server turns each person into a contact.
alter table linkedin_accounts add column connections_cursor int not null default 0;
alter table linkedin_accounts add column connections_sync_started_at timestamptz;
alter table linkedin_accounts add column connections_sync_requested boolean not null default false;
alter table linkedin_accounts add column connections_pages_today int not null default 0;
alter table linkedin_accounts add column connections_new_last_sync int;
-- Queue a full profile refresh for every imported connection (still bound by daily_cap).
alter table linkedin_accounts add column auto_refresh_profiles boolean not null default true;
