# How SapienOs collects LinkedIn data

SapienOs collects LinkedIn data with its own hand-written code, not a scraping library. A small "sync agent" calls
LinkedIn's private web API (called Voyager) using the user's own logged-in LinkedIn session.

The only third-party package involved is `zod`, used to validate settings. There is no Puppeteer, Playwright or
scraper package, and the agent never loads or reads LinkedIn pages.

## How it runs in the background

The agent runs inside the **Mac app**: a `setInterval` every 60 seconds in the Electron main process. It keeps
running from the menu bar after the window is closed, and uses a separate LinkedIn login stored inside the app.
(The agent code in `packages/agent` is written host-agnostic, so the same loop can run elsewhere later; today the
Mac app is the only host.)

## What one tick does

1. Asks the SapienOs server for its settings (pace, LinkedIn query IDs).
2. Checks that a LinkedIn login cookie (`li_at`) exists, and asks LinkedIn "who am I" at most every 6 hours, so it
   stops if the device is signed in as a different account.
3. Asks the server for one piece of work (a "lease"). The server decides order, spacing, daily caps and back-off;
   the agent just follows.
4. Does the work against LinkedIn, parses the response on the device, and uploads only the parsed result.
5. Repeats for up to 45 seconds, then waits for the next tick.

## What it collects

| Work | LinkedIn calls | Data |
|---|---|---|
| Connections page | Connection count, then a list of 40, newest first | Each connection as a contact |
| Full profile | 3 calls, a few seconds apart: top card, experience, education | Headline, jobs, education, skills, photo link |
| Light re-check | 2 calls: top card and experience | Headline, jobs, skills, photo link (education kept as stored) |

The **About / bio** section is no longer fetched (it cost a request per profile and isn't used for change signals); any previously stored bio is kept.

After each profile upload the server compares it with the stored copy and turns differences into signals: new job,
promotion, headline change, left a role, between roles.

## Safety logic

- **Pace:** about one profile every 45 seconds, with random jitter.
- **Light re-checks:** a scheduled re-check fetches 2 requests (top card + experience), not 3. Education isn't a
  signal and rarely changes, so it is fetched once at import and re-checked only about yearly (`RECHECK_FULL_DAYS`),
  or sooner if it never captured.
- **Flexers skip education entirely:** when the headline already names an elite institute (`detectInstitutes`),
  the education section is never fetched — so those contacts cost **2 requests even on the first fetch**. The
  server treats that skipped section as intentional, not an incomplete profile.
- **Throttling:** a 429, 403, 999 or LinkedIn's "Fuse limit" error pauses the queue and never overwrites stored data.
- **Logged out:** a 401 or a redirect to the login page stops work until the user signs in again.
- **Cookies:** they stay on the device. Only the `JSESSIONID` value is sent, and only to LinkedIn, as the
  anti-forgery header.

## Where the code is

| File | What it does |
|---|---|
| [`packages/agent/src/worker.ts`](../packages/agent/src/worker.ts) | The agent's tick loop, pairing and token renewal |
| [`packages/core/src/linkedin/config.ts`](../packages/core/src/linkedin/config.ts) | The LinkedIn URLs, query IDs and headers |
| [`packages/core/src/linkedin/fetch.ts`](../packages/core/src/linkedin/fetch.ts) | The profile and connections fetch sequences and error handling |
| [`packages/core/src/linkedin/parse.ts`](../packages/core/src/linkedin/parse.ts) | Turns LinkedIn's JSON into profile fields |
| [`packages/core/src/signals.ts`](../packages/core/src/signals.ts) | Change detection (new job, promotion, left a role) |
| [`packages/core/src/profile.ts`](../packages/core/src/profile.ts) | Builds the merged profile and field diffs |
| [`apps/desktop/src/agent.ts`](../apps/desktop/src/agent.ts) | The Mac app host (the only host) |
| `apps/web/src/app/api/ext/` | The server routes the agent talks to (config, status, lease, results, connections) |

## Risk

This uses LinkedIn's private API, which its user agreement doesn't allow, so accounts can be restricted.
