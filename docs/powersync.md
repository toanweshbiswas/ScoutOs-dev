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

## In the Mac app and computers' browsers (stages 1–4, live)

The Mac app always keeps a local copy. A computer's browser saves one in the background and switches to it once it
is complete (it sets the `local_copy` cookie; `lib/local-mode.ts`); until then it gets the server's pages. Phones
don't keep a copy. Where shared workers are blocked, the copy opens per tab instead. Everything below applies to
both; the wording says "this Mac" or "this browser".


- **Local copy:** the window keeps the user's data in SQLite (`components/local-data.tsx`), opened at once from
  disk and kept in sync in the background. The sidebar says where it stands (live, connecting, offline, edits
  waiting to upload).
- **One page, drawn on the Mac:** Home, People, a person, Notes, groups and Search are one page in the Mac app
  (`app/mac`, served there by `src/proxy.ts`), drawn from the local copy (`components/mac/screens.tsx`,
  `lib/local/*`). Links between them change the address in place (`components/nav.tsx`): no server trip,
  ~10–50 ms per switch. Each screen is a pure model plus a shared view (`lib/feed-model.ts`,
  `lib/people-model.ts`, `lib/person-model.ts`, `components/*-view.tsx`), so the server's version and the Mac's are
  the same screen. `?source=server` forces the server's version of any page.
- **Opens offline:** a service worker (`public/sw.js`, Mac app only) keeps the app page and code; with no network
  it opens the kept page and every local screen works. Server-only pages (Settings, Runs, Ask, Admin) show a short
  "needs the internet" page. Signing out deletes the local copy and the kept page.
- **Edits saved on the Mac first:** stars, notes, reminders, keep-in-touch, done items, groups and their members,
  related people, archive, hidden duplicates and preferences are written to the local copy (`lib/local/edits.ts`,
  chosen by `components/edits.ts`), shown at once (~100 ms) and uploaded when online, oldest first, across
  restarts. `POST /api/powersync/upload` (`lib/upload.ts`) applies each with the same checks as the website's own
  edits (only the user's rows, only editable fields, valid values); one that can't apply is skipped so it can't
  block the rest. **Newest change wins, per field:** every editable field records when it last changed
  (`field_times`, migration 0020, stamped by a trigger for any write); an uploaded edit only changes a field if it
  was made later than that (by the time it was made on the Mac, never later than now). Deletes always apply.
- **Still online only:** adding someone by LinkedIn URL, editing profile fields, merging duplicates, fetch
  controls (pause, sync now, daily limit, switch account) and Ask.

## The rest of the plan

1. **LinkedIn processing on the Mac:** the sync agent writes parsed connections and profiles into the local
   database too, so they show instantly and upload in batches.
2. **Production PowerSync instance** before more users join (the current one is a Development instance).

Phase 1 (already live) made the cloud side fast enough on its own: a page of 40 connections saves in about 15
queries instead of ~1,000, photos follow separately, and the admin panel flags stuck syncs.
