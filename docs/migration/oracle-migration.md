# Supabase → Oracle Cloud migration runbook

Status: **planning / not started.** Nothing has moved. This is the sequenced plan.

## Decisions (locked 2026-12-03)

- **Everything on one Oracle VM:** Postgres + the Next.js app + (later) the sync agent.
- **Auth:** direct Google OAuth on our own server (fully off Supabase Auth).
- **Region:** whichever Oracle region has free ARM capacity.
- **Offline sync:** keep PowerSync (re-pointed to the Oracle Postgres).
- **Storage (avatars):** Oracle local disk (`AVATAR_DIR`) — the app already supports this.

## Who does what

| | You (needs your account / card / Google console) | Me (once I can reach the VM over SSH) |
|---|---|---|
| Oracle account + VM | ✅ | |
| Open firewall ports (443, 80, 5432) | ✅ (console) | I provide exact rules |
| Give me SSH access to the VM | ✅ | |
| Google Cloud OAuth client (client id + secret) | ✅ | I provide exact settings |
| Supabase data export (or give me `DATABASE_URL`) | ✅ | I run the dump/restore if given access |
| Install Postgres/Node/nginx/certbot, configure | | ✅ (`scripts/oracle/bootstrap.sh`) |
| Run schema migrations + import data | | ✅ (`scripts/oracle/migrate-data.sh`) |
| Build direct Google OAuth in the app | | ✅ (code change, Phase 2) |
| Re-point PowerSync to Oracle Postgres | | ✅ + you click deploy in PowerSync dashboard |
| DNS / HTTPS cutover | | ✅ (certbot) + you update DNS |

## Phase 0 — Your first steps (unblocks everything)

1. **Create an Oracle Cloud account** at cloud.oracle.com (Always Free). Needs a card for identity verification (not charged on Always Free).
2. **Launch a VM:** Always Free, **Ampere ARM** (up to 4 OCPU / 24 GB) if capacity allows, else the AMD micro. OS: **Ubuntu 22.04** or **Oracle Linux 9**. Download the SSH private key.
3. **Open ports** (VCN → Security List / NSG, ingress): **22** (SSH, your IP), **80** + **443** (web), **5432** (Postgres, restricted to PowerSync's IP ranges — I'll supply them).
4. **Create a Google OAuth client** (console.cloud.google.com → APIs & Services → Credentials → OAuth client ID → Web application):
   - Authorized redirect URI: `https://<your-domain>/auth/callback`
   - Save the **Client ID** and **Client secret**.
5. **Send me:** the VM's public IP + the SSH key (or add my key), and the Google client id/secret.

## Phase 1 — Server bootstrap (me, on the VM)

Run `scripts/oracle/bootstrap.sh` on the VM. It installs and configures:
- **PostgreSQL 17**, with `wal_level = logical` (required for PowerSync) and a `powersync_role` replication user.
- **Node 22 + pnpm**, clones the repo, builds the web app.
- **nginx** reverse proxy + **certbot** (Let's Encrypt HTTPS).
- A **systemd service** for the app (auto-start, restart on crash) — replaces `scripts/mac-service.sh`.

## Phase 2 — Direct Google OAuth (me, code change)

Replace Supabase Auth with a direct Google OAuth flow (new `/auth/google` + `/auth/callback` logic, Google token exchange, user upsert into the `auth.users` shim). New env: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. Built behind the existing env checks so the current Supabase deploy keeps working until cutover. This is the biggest code piece and gets its own tested PR.

## Phase 3 — Data migration (me, needs Supabase DB access)

Run `scripts/oracle/migrate-data.sh`:
1. `pg_dump` the `public` schema + `auth.users` (id + email only) from Supabase.
2. Create the schema on Oracle by running the app's migrations **with** the local-auth-shim (creates the `auth` schema).
3. Restore the public data and the user id/email rows, preserving ids so all `user_id` references stay linked.
4. Copy avatars from Supabase Storage to the VM's `AVATAR_DIR` (script: `avatars:download`).

## Phase 4 — PowerSync re-point (me + you)

- In the PowerSync dashboard, change the Postgres connection to the Oracle host (`db.<ip>:5432`, user `powersync_role`), redeploy sync rules.
- Update `POWERSYNC_URL` / keys in the app env. Verify a device streams only its own rows.

## Phase 5 — Cutover

1. Point the public domain's DNS at the Oracle VM (certbot issues the TLS cert).
2. Set `APP_BASE_URL`, `DATABASE_URL` (local Postgres), `GOOGLE_*`, `AUTH_JWT_SECRET`, `POWERSYNC_*` in the app env on the VM.
3. Smoke test: sign in with Google, see contacts, LinkedIn sync runs.
4. Decommission Supabase + Vercel once stable.

## Honest caveats

- **Not "$0 effort":** you now run backups (nightly `pg_dump` to Oracle Object Storage — free tier), security updates, and uptime.
- **Oracle reclaims idle free VMs** and ARM capacity is often scarce — expect retries when launching.
- **LinkedIn ToS/account risk** is unchanged by any of this.
- Keep Supabase + Vercel running until Phase 5 is verified, so there's always a working fallback.

## Hybrid always-on sync (Mac + VM)

Goal: the whole list syncs ASAP, then low-volume re-check batches keep it fresh, scaling safely to 500/day by
combining an **always-on Mac** (home IP, preferred) with a **VM failover** (datacenter IP, only while the Mac is
offline). The server owns all pacing/caps/back-off on one per-user row, so the Mac and the VM share one daily cap
and cannot burst — the VM is just another paired device (`kind='vm'`) pulling the same lease endpoint.

### Server env (apps/web/.env.local on the VM)
- `LINKEDIN_COOKIE_KEY` — a long random string (e.g. `openssl rand -hex 32`). Encrypts users' LinkedIn cookies at
  rest (AES-256-GCM). The **same value** is used by the web app (to store) and the runner (to decrypt). Unset =
  VM cookie storage is off and the feature is inert.
- `VM_SYNC_ENABLED` — `0` (default/kill switch) or `1`. The runner syncs nobody until this is `1`.
- Optional tuning (see `apps/web/src/lib/settings.ts`): `LINKEDIN_VM_SPACING_MS` (default 75s, slower than the
  Mac's `LINKEDIN_SPACING_MS`), `VM_OFFLINE_MINUTES` (5), `VM_STANDDOWN_HOURS` (8), `VM_RUNNER_POLL_MS` (30s),
  `VM_RUNNER_CONCURRENCY` (2). The daily cap default is now 500 (`LINKEDIN_DEFAULT_DAILY_CAP`, max 500).

### Deploy the VM runner
```
cd /opt/sapienos && git pull
pnpm install --frozen-lockfile
pnpm --filter web db:migrate            # applies 0022_vm_sync.sql
pnpm --filter web build && sudo systemctl restart sapienos
pnpm --filter agent-runner build
sudo cp scripts/oracle/scoutos-agent.service /etc/systemd/system/ && sudo systemctl daemon-reload
sudo systemctl enable --now scoutos-agent
```
Flip it on by setting `VM_SYNC_ENABLED=1` in `.env.local`, then `sudo systemctl restart sapienos scoutos-agent`.
**Instant kill-switch:** set `VM_SYNC_ENABLED=0` and `sudo systemctl restart scoutos-agent` → back to Mac-only.

### How it routes ("if X → route Y")
- **Mac online** (a non-vm device or desktop session seen within `VM_OFFLINE_MINUTES`) → the VM skips that user.
- **Mac offline** → the VM leases for that user (slower `LINKEDIN_VM_SPACING_MS`), including the first full sync.
- **Rate-limit on the VM** (403/429/999/Fuse) → the VM stands down for that user for `VM_STANDDOWN_HOURS`
  (`vm_stood_down_until`) and leaves the account to the Mac; the Mac's own shared back-off is unchanged.
- **Logged out on the VM** (401) → the account goes `needs_auth` and the stored cookie replica is wiped; the Mac
  re-login re-uploads a fresh cookie.

### Always-on Mac
The Mac app now starts at login by default (hidden, menu bar; the user's own "Start at login" choice still wins
after the first run), wakes-and-syncs on resume/unlock, and uploads its LinkedIn cookie (encrypted at rest) only
when it changes, wiping it on logout. A closed laptop lid still sleeps the Mac — that's when the VM takes over.

### Caveat (unchanged honesty)
The VM egresses from the Oracle datacenter IP. The routing (prefer Mac, stand down on flags, slower pace)
*manages* the detection risk; it does not remove it. For per-user clean IPs you'd need residential proxies (paid).
