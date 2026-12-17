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

## Sync: Mac-only

LinkedIn sync runs **only in each user's Mac app** (home IP). The server owns all pacing/caps/back-off on one
per-user `linkedin_accounts` row, so a user's account can't burst. The daily cap default is 500
(`LINKEDIN_DEFAULT_DAILY_CAP`, max 500).

> **Removed (Dec 2026): VM failover.** A server-side runner on the VM (`apps/agent-runner`, `scoutos-agent.service`)
> could take over sync from the datacenter IP while a user's Mac was offline, using an encrypted cookie replica
> (`linkedin_sessions`, `LINKEDIN_COOKIE_KEY`) and `kind='vm'` device routing. It egressed from the Oracle
> datacenter IP — inherently more detectable to LinkedIn than a home IP — and required storing users' LinkedIn
> cookies on the VM. Judged not worth the risk for the throughput gain and removed completely (migration
> `0026_remove_vm_sync.sql`). The VM now only runs Postgres and serves the web app.
