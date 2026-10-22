# Offline-first sync with PowerSync

Goal: whether you're online or not, on the Mac app or the website, you always see and edit your latest data.
Every device keeps its own copy in a local database, reads from it instantly, saves edits to it first, and
syncs with the cloud whenever it's online. When the same thing was changed in two places, the **latest change
wins, per field** (so a note added on one device and a star added on another are both kept).

Supabase Postgres stays the cloud copy and the source of truth. [PowerSync](https://www.powersync.com) is the
sync engine between it and each device's local SQLite database.

```
 Mac app (local SQLite) ──┐                         ┌── reads & offline edits, instant
                          ├── PowerSync service ────┤
 Browser (local SQLite) ──┘   (streams changes)     └── Supabase Postgres (cloud copy)
                                     ▲
                 uploads of local edits go through /api/powersync/upload (checks + latest-wins merge)
```

## What's in place (phase 2 groundwork)

| Piece | Where |
|---|---|
| Logical replication | Already on in Supabase (`wal_level = logical`) |
| Publication `powersync` (26 user tables; server-only tables excluded) | `apps/web/db/migrations/0018_powersync_publication.sql` |
| Sync Streams: each user gets only their own rows (one auto-subscribed stream) | `apps/web/powersync/sync-streams.yaml` |
| Token for a signed-in user (browser cookie, or Mac app device token) | `GET /api/powersync/token` |
| Public key PowerSync uses to check those tokens | `GET /api/powersync/jwks` |
| Signing key | `POWERSYNC_PRIVATE_KEY` in `apps/web/.env.local` (also needed on Netlify) |

Not synced to devices: sign-in sessions, device tokens, sign-in codes, admin tables (access list, audit,
suspensions, settings) and the photo queue. Photos themselves stay behind `/api/avatars/<id>`.

## Status (2026-10-22)

Live (Development instance, region IN): `https://6ad9a298c5a992bdd04e16e8.powersync.journeyapps.com`, connected to
Supabase as `powersync_role` (read-only, the 26 published tables only, password held only by PowerSync), Sync
Streams from `apps/web/powersync/sync-streams.yaml`, client auth via the JWKS URI and the instance URL as audience.
Checked end to end: a token from the live site streams the user's full data (40,115 rows) and nobody else's; no
token or a token signed with another key is refused. `POWERSYNC_URL` is set locally and on Vercel.

## Setting up PowerSync (needs your account)

1. **Create a PowerSync account** at powersync.com and a new **instance** in the region closest to Supabase
   (Singapore / ap-southeast if offered).
2. **A database role for PowerSync.** In Supabase → SQL Editor, run (choose your own password, letters and
   numbers only):
   ```sql
   create role powersync_role with replication bypassrls login password 'CHOOSE_A_PASSWORD';
   grant select on all tables in schema public to powersync_role;
   alter default privileges in schema public grant select on tables to powersync_role;
   ```
3. **Connect the instance to Supabase:** in the PowerSync dashboard, add a Postgres connection using
   Supabase → Connect → **Direct connection** host (`db.<ref>.supabase.co`, port 5432), database `postgres`,
   user `powersync_role` and the password from step 2. (Replication needs the direct connection, not the pooler.)
4. **Sync Streams:** paste the contents of `apps/web/powersync/sync-streams.yaml` and deploy them.
5. **Client auth:** choose "Custom auth / JWKS", with
   - JWKS URI: `https://sapienos-ai.netlify.app/api/powersync/jwks`
   - Audience: the instance URL (shown in the dashboard, like `https://xxxx.powersync.journeyapps.com`).
6. **Tell the app where PowerSync is:** add to `apps/web/.env.local` **and** Netlify's environment variables:
   - `POWERSYNC_URL` = the instance URL
   - `POWERSYNC_PRIVATE_KEY` = the same value as in `.env.local` (Netlify only)

   then redeploy. `/api/powersync/jwks` starts answering and the dashboard shows the connection as healthy.

## The rest of the plan

1. **Mac app local database:** the PowerSync client in the Mac app, syncing the user's bucket into SQLite.
2. **Screens read locally:** one section at a time (People, person page, Home feed, Notes, Groups), the window's
   pages query the local database instead of the server.
3. **Offline edits:** stars, notes, groups, reminders, keep-in-touch and archive are written locally and queued;
   `/api/powersync/upload` applies them with per-field "latest change wins" (using when the change was made,
   not when it arrived), deletes win over older edits, and rejects anything outside the user's own data.
4. **LinkedIn processing on the Mac:** the sync agent writes parsed connections and profiles into the local
   database too, so they show instantly and upload in batches.
5. **The website:** the same local database in the browser (PowerSync's web SDK), so the website is instant and
   works offline as well.
6. **Automatic Mac app updates**, so every device understands the current data format.

Phase 1 (already live) made the cloud side fast enough on its own: a page of 40 connections saves in about 15
queries instead of ~1,000, photos follow separately, and the admin panel flags stuck syncs.
