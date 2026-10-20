-- Extension tokens expire after 30 days and are renewed in place by the extension before that.
-- The previous token stays valid for a short grace period so a renewal lost mid-flight can't lock it out.
alter table extension_devices add column expires_at timestamptz not null default now() + interval '30 days';
alter table extension_devices add column prev_token_hash text;
alter table extension_devices add column prev_valid_until timestamptz;
alter table extension_devices add column rotated_at timestamptz;
create index on extension_devices (prev_token_hash) where prev_token_hash is not null;
