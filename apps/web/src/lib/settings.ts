import { z } from "zod";

// Every tunable limit in one place, read from the environment with safe defaults and hard bounds.
// Bounds exist so a typo can't turn the app into something that hammers LinkedIn: the minimum gap
// between requests and the maximum daily cap are enforced here, not just documented.
//
// Per-user choices (today: the daily profile cap) live in the database and are clamped to these bounds.

const num = (def: number, min: number, max: number) => z.coerce.number().int().min(min).max(max).default(def);

const schema = z.object({
  // Pace of LinkedIn requests (milliseconds).
  LINKEDIN_SPACING_MS: num(35_000, 20_000, 600_000), // minimum gap between two profiles / connection pages
  LINKEDIN_JITTER_MS: num(20_000, 0, 600_000), // random extra wait on top of the gap
  LINKEDIN_SECTION_GAP_MS: num(2_500, 500, 30_000), // gap between the 4 calls of one profile

  // Daily limits.
  LINKEDIN_DEFAULT_DAILY_CAP: num(500, 1, 500), // full profiles a day for a new account
  LINKEDIN_MAX_DAILY_CAP: num(500, 1, 500), // the most a user can choose in Runs (each account picks its own)
  CONNECTIONS_PAGES_PER_DAY: num(100, 1, 500), // 40 connections per page

  // Hybrid sync: a server-side runner on the VM takes over a user's sync only while their Mac is offline.
  // The Mac (home IP) is always preferred; the VM uses the datacenter IP, so it runs slower and stands down
  // on any LinkedIn flag. VM_SYNC_ENABLED is the kill switch (0 = VM never syncs anyone → today's behaviour).
  VM_SYNC_ENABLED: num(0, 0, 1),
  LINKEDIN_VM_SPACING_MS: num(75_000, 20_000, 600_000), // the VM paces slower than the Mac's LINKEDIN_SPACING_MS
  VM_OFFLINE_MINUTES: num(5, 1, 240), // a Mac is "offline" (VM may take over) after this long with no contact
  VM_STANDDOWN_HOURS: num(8, 1, 168), // after a rate-limit on the VM, the VM leaves that user to the Mac this long
  VM_RUNNER_POLL_MS: num(30_000, 5_000, 600_000), // how often the VM runner scans for eligible users

  // When LinkedIn pushes back: pause for BASE, doubling each time, up to MAX (minutes).
  RATE_LIMIT_PAUSE_MINUTES: num(60, 5, 24 * 60),
  RATE_LIMIT_MAX_PAUSE_MINUTES: num(24 * 60, 60, 7 * 24 * 60),

  // How often things repeat.
  CONNECTIONS_SYNC_HOURS: num(24, 1, 24 * 7),
  RECHECK_CLOSE_DAYS: num(7, 3, 365), // starred & keep-in-touch
  RECHECK_ACTIVE_DAYS: num(14, 3, 365), // a signal, note or reminder recently
  RECHECK_EVERYONE_DAYS: num(45, 7, 365),
  // Re-checks are light (top card + experience, 2 requests) until the last full fetch (all 4) is this old.
  RECHECK_FULL_DAYS: num(365, 1, 1095),
  RECHECK_ACTIVE_WINDOW_DAYS: num(60, 7, 365), // what counts as "recently"

  // What the feed shows.
  FEED_DAYS: num(30, 1, 365),
  NEW_CONNECTION_DAYS: num(14, 1, 90),
});

export type Settings = z.infer<typeof schema>;

let cached: Settings | undefined;
export function settings(): Settings {
  if (!cached) cached = schema.parse(process.env);
  return cached;
}

export const clampDailyCap = (n: number) => Math.max(1, Math.min(settings().LINKEDIN_MAX_DAILY_CAP, Math.round(n)));

// "about 1 a minute", "about every 40 seconds", "about every 3 minutes": average gap = spacing + half the jitter.
export function paceLabel(spacingMs = settings().LINKEDIN_SPACING_MS, jitterMs = settings().LINKEDIN_JITTER_MS): string {
  const avg = spacingMs + jitterMs / 2;
  if (avg < 90_000 && avg >= 50_000) return "about 1 a minute";
  if (avg < 50_000) return `about every ${Math.round(avg / 5_000) * 5} seconds`;
  return `about every ${Math.round(avg / 60_000)} minutes`;
}

export function pauseLabel(): string {
  const { RATE_LIMIT_PAUSE_MINUTES: base, RATE_LIMIT_MAX_PAUSE_MINUTES: max } = settings();
  const fmt = (m: number) => (m % 60 === 0 ? `${m / 60} hour${m === 60 ? "" : "s"}` : `${m} minutes`);
  return `${fmt(base)}, doubling each time up to ${fmt(max)}`;
}
