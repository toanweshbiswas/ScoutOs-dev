# Data-leak audit: sapienos-ai.netlify.app (2026-12-02)

**Is user data exposed?** NO evidence found. Every backend endpoint requires a key the app never ships to the
browser; the public data API is revoked for anonymous and signed-in Supabase roles; every sync route is
authenticated and scoped to one user.

Scope: the live site, its JS bundles, and the backend hosts the app calls (Supabase project
`zdmteakqsiofindjbssc`). Read-only; no writes, no accounts created, no secrets used. The repository and built
Mac-app bundle were scanned locally.

## Findings

| # | Severity | Issue | Status | Where | Fix |
|---|---|---|---|---|---|
| 1 | Low | No HTTP security headers (HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy); `x-powered-by: Next.js` advertised | FIXED | `apps/web/next.config.ts` | Added a `headers()` block and `poweredByHeader: false`; verified all six headers now emit on pages and API routes |
| 2 | Info | Mac app shipped its full original TypeScript source via an inline source map | FIXED (earlier this session) | `apps/desktop/build.mjs` | Release builds now minified, no source map; `asar: true` |
| 3 | Info | pg_graphql introspection is enabled for the public key (`POST /graphql/v1` returns the schema type names) | OPEN | Supabase project `zdmteakqsiofindjbssc` | Harmless here — the underlying tables are permission-denied so no data is reachable; table names already surface in PostgREST errors. Optionally disable the GraphQL endpoint for anon in the dashboard |

No Critical, High or Medium findings.

## What passed (tested and blocked)

- **Supabase REST API — with a VALID publishable key (confirmed 2026-12-02).** Using the project's real publishable key (`sb_publishable_…`, public-by-design) as both `apikey` and bearer, every app table — `contacts, contact_profiles, lookups, lookup_enrichment, enrichment_changelog, linkedin_accounts, extension_devices, refresh_jobs, contact_notes, reminders, social_edges, pending_avatars` — returned **HTTP 401, Postgres error 42501 (permission denied)**, no row counts, no data. `GET /rest/v1/` (OpenAPI) returned 401. This is migration 0019 working in production: even an attacker holding the public key reads nothing. The key is also **not shipped to the browser** (sign-in is server-side; the browser syncs through PowerSync with a per-user token), so there is no key to steal in the first place.
- **Supabase Storage (with the valid key)** — bucket listing returned `[]` (no buckets visible to the public role); the `avatars` bucket is not public (`/object/public/avatars/...` → 400); object listing returned `[]`. No file exposure.
- **Supabase Auth** — signup is open (`disable_signup: false`) but email confirmation is required (`mailer_autoconfirm: false`). Not a data risk: the `authenticated` role is also revoked by 0019, so even a confirmed account reads nothing through the data API.
- **Data-API lockdown** — migration `0019_close_data_api.sql` revokes all table, sequence and function privileges from the `anon` and `authenticated` roles (plus default privileges for future tables). RLS is enabled on 14 tables with 7 policies. Defence in depth.
- **Sync + token routes** — `/api/ext/config` and `/api/powersync/token` returned **401** without a bearer token. Every `/api/ext/*` route calls `requireExtension` (token stored as a SHA-256 hash, checked for revocation and expiry) and scopes all work to the token's `userId`.
- **Admin** — `/admin` redirects to login (307), not open.
- **JS bundles** — no secrets, no Supabase URL/anon key, no JWTs, and **no source maps** on the public login bundles.
- **Exposed files** — `/.env`, `/.git/config`, `/api/debug`, `/api/env`, `/openapi.json`, `/dashboard`, `/backup.sql` etc. all return the 404 baseline.
- **Storage** — the `avatars` bucket is private and served through `/api/avatars/<id>` (requires a signed-in user); no public bucket listing.
- **Session cookie** — `httpOnly`, `sameSite=lax`, `secure` over HTTPS.
- **Repository + built Mac-app bundle** — no `sb_secret_`, `sk_live_`, `sk-ant-`, `postgres://`, private keys or AWS keys. Server secrets (`DATABASE_URL`, `SUPABASE_SECRET_KEY`, `AUTH_JWT_SECRET`, `POWERSYNC_PRIVATE_KEY`, `ANTHROPIC_API_KEY`) are referenced only in server modules; no `'use client'` file imports them; no `NEXT_PUBLIC_` variables exist.

## Rotate these secrets now

None found exposed. (Separately, `docs/hosting.md` step 1 still notes the database password once appeared in a chat
transcript and should be reset — unrelated to this audit, but worth closing.)

## Cross-user isolation (exercised 2026-12-02)

Run against the real app locally (embedded DB, dev sign-in) with two accounts, A (36 seeded contacts) and B (0):

- B opening A's contact page `/people/<A-contact-id>` → **HTTP 404**, no A data in the body. PASS.
- B's `/people` list → **0 contacts**, does not contain A's contact id. PASS.
- B's `/api/dev/stats` → `contacts: 0`; A's 36 are invisible. PASS.

This exercises the real authorization path: every read is scoped by the session's `userId` (`loadPerson(userId, id)`),
and every mutation goes through `owned(userId, contactId)`, which 404s on a contact the caller doesn't own.
Conclusion: one user cannot see or reach another user's data through the app.

## Not tested

- **CORS / preview deployments** — not probed.
- **Cross-user isolation at the Supabase RLS layer** — the app-layer isolation is confirmed (above); RLS policies are a second layer that was read in the migrations but not exercised per-policy. Supabase's own Security Advisor covers this.

## Next steps

1. Deploy the header fix (already in `next.config.ts`) and the minified Mac-app build.
2. Consider a Content-Security-Policy (deliberately left out here — a strict CSP needs per-release testing against the app's own inline/bootstrap scripts, or it breaks the app).
3. Run Supabase's own Security Advisor in the dashboard for a schema-level second opinion.
4. Optional cross-user test: create two accounts, sign in, and confirm each sees only its own contacts.

## A note on "no one can see how it works"

The server logic (how LinkedIn is fetched, how changes are detected, the limits) runs on the server and is never
sent to anyone — that is already private. The Mac app and any browser code must run on the user's device, so they
can always be read with effort; minifying and stripping source maps raises that effort but cannot make them
unreadable. What actually protects the business is what this audit confirms: no secrets ship to clients, the
database is unreachable without a server-held key, and every route is authenticated and user-scoped.
