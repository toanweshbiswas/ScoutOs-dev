-- Remove the VM sync-worker completely (the code is removed in the same change). The VM runner egressed from the
-- Oracle datacenter IP and required storing users' LinkedIn cookies on the VM; judged not worth the risk for the
-- throughput gain. This reverses 0022_vm_sync.sql and 0023_vm_cookie_jar.sql. Sync is now Mac-only; the VM keeps
-- running only Postgres and the web app.

-- 1) Drop the encrypted cookie replica (jar column goes with it). This deletes any stored cookies — they were only
--    a copy of the live LinkedIn session each Mac already holds, so nothing real is lost.
drop table if exists linkedin_sessions;

-- 2) Retire the per-user VM-only pause gate.
alter table linkedin_accounts drop column if exists vm_stood_down_until;

-- 3) Remove any VM device tokens, then drop the device-kind column (every remaining device is the Mac app).
delete from extension_devices where kind = 'vm';
alter table extension_devices drop column if exists kind;

-- 4) Drop the runtime VM kill-switch setting, if it was ever written.
delete from app_settings where key = 'vm_sync_enabled';

-- 5) Daily cap stays 500 for everyone, no longer tied to the VM migration (0021 had set it to 300, 0022 to 500).
alter table linkedin_accounts alter column daily_cap set default 500;
update linkedin_accounts set daily_cap = 500, updated_at = now() where daily_cap <> 500;
