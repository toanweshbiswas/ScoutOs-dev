-- Hybrid sync: a server-side runner on the VM can take over a user's LinkedIn sync while their Mac is offline.
-- The Mac (home IP) is always preferred; the VM uses the datacenter IP, paces slower, and stands down on any flag.

-- 1) Raise the default daily cap to 500 (was 300); existing accounts move to 500 too. Pacing between profiles and
--    LinkedIn's own slow-down signals are unchanged, and the Mac + VM share this one per-account cap.
alter table linkedin_accounts alter column daily_cap set default 500;
update linkedin_accounts set daily_cap = 500, updated_at = now() where daily_cap <> 500;

-- 2) Tell devices apart so flag-routing can treat a datacenter-IP (VM) rate-limit differently from the Mac's.
--    Only 'vm' is acted on; existing devices are the Mac app.
alter table extension_devices add column kind text not null default 'desktop'; -- 'desktop' | 'extension' | 'vm'

-- 3) The VM-only pause gate: a rate-limit that happens on the VM parks the VM for this user until this time,
--    while the Mac (home IP) keeps working. Separate from paused_until, which pauses the whole account.
alter table linkedin_accounts add column vm_stood_down_until timestamptz;

-- 4) The user's LinkedIn session cookie, stored encrypted so the VM can authenticate as the user when the Mac is
--    offline. The Mac is the source of truth and refreshes this; it is wiped on logout. Only ciphertext is kept
--    (AES-256-GCM); the key lives in the server's environment, never in the database.
create table linkedin_sessions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  li_at_enc bytea not null,
  jsessionid_enc bytea,
  updated_at timestamptz not null default now()
);
alter table linkedin_sessions enable row level security; -- server only
