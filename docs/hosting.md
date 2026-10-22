# Hosting: the app server in Singapore, next to the database

The database (Supabase) is in Singapore. Netlify's free plan runs the app in the US, so every page and every sync
upload makes dozens of trips across the Pacific (pages 3–10 s, a page of connections ~10 s). Running the app on
Vercel in Singapore (`sin1`, set in `apps/web/vercel.json`) makes those trips a few milliseconds.

The public address stays **https://sapienos-ai.netlify.app**: Netlify forwards every request to Vercel at its edge.
So installed Mac apps, the download link, Google and Supabase settings all keep working unchanged.

```
Users ──► sapienos-ai.netlify.app (forwards) ──► Vercel, Singapore ──► Supabase, Singapore
```

## Secrets: where they live, and where they never go

| Secret | Lives only in |
|---|---|
| Database password (`DATABASE_URL`) | `apps/web/.env.local` on your Mac, the host's environment variables (Vercel; Netlify until it only forwards) |
| `SUPABASE_SECRET_KEY`, `AUTH_JWT_SECRET`, `POWERSYNC_PRIVATE_KEY` | same |
| PowerSync's database role password | the PowerSync dashboard |

Never in the Mac app, the browser code, the Chrome extension, git or the public releases repo (audited
2026-10-22: none found). Installed apps only ever hold a per-device sync token (revocable from the admin panel) and
the signed-in user's own session. The public Supabase key can't read or write any app table (migration 0019 removes
the public data API's access; row-level security stays on as a second layer).

## Status (2026-10-22)

Live: Vercel project `sapien-os-ai` runs in Singapore (`sin1`); `netlify.toml` (repository root and `apps/web`)
forwards `sapienos-ai.netlify.app` to `sapien-os-ai.vercel.app`. Measured through the public address: pages
0.5–1 s (were 3–10 s), a page of 40 connections saves in ~0.3 s (was ~10 s). Still to do: change the database
password (step 1) and update `DATABASE_URL` in `.env.local` and in Vercel.

## Steps

1. **Change the database password** (it appeared in a chat transcript once). Supabase → Project Settings →
   Database → Reset database password. Letters and numbers only. Put the new one in `DATABASE_URL` in
   `apps/web/.env.local`, and in Netlify's `DATABASE_URL` too until step 4.
2. **Vercel:** sign in at vercel.com with GitHub (`toanweshbiswas`) → Add New → Project → import
   `toanweshbiswas/SapienOs.ai`:
   - Root Directory: `apps/web` (framework: Next.js, detected)
   - Environment variables: paste the generated `.env.vercel` (see below), then Deploy.
   - The region comes from `vercel.json` (Singapore, `sin1`).
3. **Check it:** open the `https://….vercel.app` address Vercel gives you; it should show the login page.
4. **Forward Netlify to Vercel:** add `netlify.toml` (below) at the repository root, with the Vercel address, and in
   Netlify set Build settings → Base directory to empty (the repository root). Netlify then serves nothing itself
   and forwards everything; its environment variables can be deleted.

```toml
# netlify.toml: sapienos-ai.netlify.app forwards everything to the app on Vercel (Singapore).
[build]
  command = "echo forwarding to Vercel"
  publish = "deploy/netlify-forward"

[[redirects]]
  from = "/*"
  to = "https://VERCEL-ADDRESS/:splat"
  status = 200
  force = true
```

### Environment variables for Vercel

| Key | Value |
|---|---|
| `APP_BASE_URL` | `https://sapienos-ai.netlify.app` (the public address, not the Vercel one) |
| `DATABASE_URL` | the new one from step 1 |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` | as in `.env.local` |
| `AUTH_JWT_SECRET` | as on Netlify (keeps everyone signed in), or a new one (everyone signs in again) |
| `ADMIN_EMAILS` | `work.anweshbiswas@gmail.com` |
| `POWERSYNC_PRIVATE_KEY` (and later `POWERSYNC_URL`) | as in `.env.local` |
| `LINKEDIN_*` | optional, as in `.env.local` |
