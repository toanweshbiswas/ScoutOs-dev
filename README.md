# SapienOs

A rebuild of Mesh's LinkedIn profile refresh, enrichment model and contact page. The plan is in
`../mesh/replica/` (recon, architecture, schema).

```
apps/web        Next.js app: contacts, contact page with per-field sources, sync API
apps/desktop    Mac app (Electron), like Mesh's: the web app in a window, an in-app LinkedIn login,
                and the sync agent in the background with a menu-bar icon
apps/extension  Chrome MV3 extension: the same sync agent inside Chrome, for people without the Mac app
packages/agent  the sync agent both of them run (lease work, call LinkedIn, upload parsed results)
packages/core   shared: Voyager request builder + parsers, profile builder, change diff
```

## Keep the server running (macOS)

```bash
scripts/mac-service.sh install         # builds, then starts at login and restarts on crash (production build)
scripts/mac-service.sh rebuild         # after changing code: stop, build, start (about 15s)
scripts/mac-service.sh install --dev   # development server instead: reloads code live, but pages are much slower
scripts/mac-service.sh status          # shows the mode and whether it answers
scripts/mac-service.sh logs            # ~/Library/Logs/mesh-clone-web.log (build output: …log.build)
scripts/mac-service.sh restart         # after changing .env.local
scripts/mac-service.sh uninstall
```

The production build runs with `LOCAL_MODE=1`, which allows a production build on localhost; without `DATABASE_URL`
it uses the embedded database (`.pglite`) and the email-only dev sign-in. The app refuses `LOCAL_MODE=1` unless `APP_BASE_URL` is localhost, so a hosted deployment can't use it.

The embedded database allows one server at a time, so don't also run `pnpm dev` on port 3200 while the service is
installed.

## Sign in

Log in and sign up go through Supabase Auth ("Continue with Google"; Apple later): the first sign-in creates the
account. Accounts and all data live in the Supabase project. In `apps/web/.env.local` set `DATABASE_URL` (Connect →
Session pooler), `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (see `.env.example`), run `pnpm --filter web db:migrate`,
then `scripts/mac-service.sh restart`. In Supabase, enable Google under Authentication → Sign In / Providers and add
`http://localhost:3200/auth/callback` under URL Configuration → Redirect URLs. The Mac app signs in through your
normal browser (Google blocks sign-in inside app windows) and comes back over a `sapienos://` link.

Without those settings the app runs on the embedded database with a no-password local sign-in (`DEV_AUTH=1`),
for development only.

## Mac app

```bash
pnpm --filter desktop start                                   # dev: opens the app against localhost:3200
MESH_APP_URL=https://your-app.netlify.app pnpm --filter desktop dist   # unsigned "SapienOs.app" in apps/desktop/release
```

Which server the app opens, first match wins: `MESH_APP_URL` in the environment, `appUrl` in
`~/Library/Application Support/Mesh clone/config.json` (the data folder keeps its original name so the LinkedIn login survives the rename) (menu bar → **Change server…**), then the URL baked in at
build time. Plain http is only accepted for localhost.

## Extension for production

```bash
APP_ORIGINS=https://your-app.netlify.app pnpm build:ext                          # one site
APP_ORIGINS=https://your-app.netlify.app,http://localhost:3200 pnpm build:ext    # production + local
```

The extension may only pair with and talk to the listed origins (https, or http on localhost).

## Limits and settings

Every limit (request pace, daily caps, rate-limit pauses, re-check cadence, feed windows) is an environment variable
with a default and hard bounds, listed in `apps/web/.env.example` and enforced in `apps/web/src/lib/settings.ts`.
Each user can lower or raise their own daily profile limit in **Runs**, up to `LINKEDIN_MAX_DAILY_CAP`.

## Dev-only routes

`/api/dev/*` never exists in production and always acts on the signed-in user only. The mock LinkedIn,
`seed-signals` and `rewind-profiles` routes also require `MOCK_VOYAGER=1`; capture requires `CAPTURE_VOYAGER=1`.

Sign in to the web app inside the window; the app pairs itself. Use **LinkedIn → Sign in to LinkedIn** (or the
menu-bar icon) to log in to LinkedIn in the app's own window; that login stays in the app's data folder on this
Mac. Closing the window keeps it syncing from the menu bar; "Start at login" is in the menu-bar menu.
The build is unsigned: the first time, right-click the app → Open. Distributing it to others needs an Apple
Developer ID for signing and notarisation.

## Run it locally

```bash
pnpm install
cp apps/web/.env.example apps/web/.env.local   # set AUTH_JWT_SECRET (32+ chars)
pnpm dev                                       # http://localhost:3200, embedded Postgres in apps/web/.pglite
pnpm build:ext                                 # apps/extension/dist
```

Load `apps/extension/dist` in Chrome (chrome://extensions → Developer mode → Load unpacked) and sign in at
localhost:3200 in the same Chrome. The extension pairs itself on the first page load (no token to copy),
renews its 30-day token during the last 7 days, re-pairs if you switch accounts or revoke it, and shows a
"!" badge when it needs you (not connected, or logged out of LinkedIn). From then on it runs by itself:

- **Contact sync:** pages through your LinkedIn connections (newest first, 40 per page) and turns each one into
  a contact; re-syncs every 24 h and stops at the first page with nobody new. "Sync now" forces a run.
- **Full profiles:** every imported connection is queued for a full refresh (experience, education, About),
  bound by the daily cap. Turn it off on the LinkedIn page. You can still add a single profile by URL.

- `MOCK_VOYAGER=1` points the extension at local fixtures (`packages/core/fixtures`), so you can try the
  whole flow without touching linkedin.com. Handles `rate-limit-demo`, `logged-out-demo` and `missing-demo`
  return 429, 401 and 404.
- A second, mock-only instance can run beside the real one: `PGLITE_DIR`, `NEXT_DIST_DIR` and `APP_BASE_URL`
  separate it (see the `mesh-web-mock` launch config), and `APP_ORIGIN=… OUT_DIR=dist-mock pnpm build:ext`
  builds a matching extension.
- `node apps/extension/scripts/run-worker.ts` (with `MESH_TOKEN`) runs the extension's worker from Node.
- `pnpm test` runs the core and extension tests.

## Safety limits (server-enforced)

One request at a time, about a minute apart (45 s + up to 30 s jitter); 60 profiles and 100 connection pages per day;
LinkedIn throttling (429, 403, or a GraphQL "Fuse limit was reached" error) pauses for 1 h, doubling up to 24 h, and never
overwrites stored data; 401/403 stops until you log back in to LinkedIn. LinkedIn cookies never leave the browser.
This uses LinkedIn's private web API, which its user agreement doesn't allow; accounts can be restricted.
