import type { Db } from "./db";
import { settings } from "./settings";

// Re-check schedule. Every profile is fetched again on a cadence that depends on how much the person
// matters to you; due profiles are queued as "stale" refresh jobs and share the same daily limit as
// everything else, so re-checks never add LinkedIn traffic beyond the cap.
//
//   tier       who                                                   every (default)   queue priority
//   close      starred, or keep-in-touch set                         7 d               80
//   active     a signal, note or reminder in the last 60 days        14 d              60
//   everyone   all other connections                                 45 d              20
//
// A re-check of someone whose full profile is recent (RECHECK_FULL_DAYS) is light: the top card and
// experience only, 2 LinkedIn requests instead of 4 (see lease in lib/linkedin.ts).
//
// Priorities slot between a user-requested fetch (100) and first-time imports (50): close and active
// people are re-checked before strangers get their first fetch; everyone else waits behind imports.

// Intervals and the "recently" window come from lib/settings.ts; priorities are fixed by design.
export type RecheckTier = "close" | "active" | "everyone";
export function recheckTiers(): { tier: RecheckTier; everyDays: number; priority: number; label: string }[] {
  const s = settings();
  return [
    { tier: "close", everyDays: s.RECHECK_CLOSE_DAYS, priority: 80, label: "Starred & keep-in-touch" },
    { tier: "active", everyDays: s.RECHECK_ACTIVE_DAYS, priority: 60, label: "Recently active" },
    { tier: "everyone", everyDays: s.RECHECK_EVERYONE_DAYS, priority: 20, label: "Everyone else" },
  ];
}

const PLAN_EVERY_MS = 60 * 60_000;

// Adaptive cadence: an "everyone"-tier profile that keeps coming back unchanged has its interval widened by
// 2^(unchanged re-checks), capped at this multiplier. With the 45-day base that's 45 → 90 → 180 → 360 days, so a
// truly-dormant contact settles at a yearly check while budget frees up for profiles that actually change. "close"
// and "active" tiers are never widened (you've starred them, or they moved recently). Resets on any change.
const EVERYONE_BACKOFF_MAX_MULT = 8;

// Shared SQL: one row per fetched LinkedIn contact with its tier, interval, priority and due time.
// Every interpolated value is an integer from validated settings.
const tieredSql = (TIERS = recheckTiers(), ACTIVE_WINDOW_DAYS = settings().RECHECK_ACTIVE_WINDOW_DAYS) => `
  with base as (
    select c.id as contact_id, c.user_id, p.linkedin_fetched_at as fetched_at, p.unchanged_rechecks,
           (select cl.lookup_id from contact_lookups cl join lookups l on l.id = cl.lookup_id
             where cl.contact_id = c.id and l.type = 'linkedin' order by cl.is_primary desc limit 1) as lookup_id,
           case
             when c.starred_at is not null or exists (select 1 from reconnect_cadences r where r.contact_id = c.id) then 'close'
             when exists (select 1 from enrichment_changelog e where e.contact_id = c.id and e.created_at > now() - interval '${ACTIVE_WINDOW_DAYS} days')
               or exists (select 1 from contact_notes n where n.contact_id = c.id and n.created_at > now() - interval '${ACTIVE_WINDOW_DAYS} days')
               or exists (select 1 from reminders m where m.contact_id = c.id and m.created_at > now() - interval '${ACTIVE_WINDOW_DAYS} days')
             then 'active'
             else 'everyone'
           end as tier
      from contacts c join contact_profiles p on p.contact_id = c.id
     where c.user_id = $1 and c.archived_at is null and c.merged_into_id is null and p.linkedin_fetched_at is not null
  ),
  tiered as (
    select b.*,
           (case b.tier ${TIERS.map((t) => `when '${t.tier}' then ${t.everyDays}`).join(" ")} end)
             * (case when b.tier = 'everyone'
                     then least(power(2::numeric, least(b.unchanged_rechecks, 20)), ${EVERYONE_BACKOFF_MAX_MULT})::int
                     else 1 end) as every_days,
           case b.tier ${TIERS.map((t) => `when '${t.tier}' then ${t.priority}`).join(" ")} end as priority
      from base b where b.lookup_id is not null
  )`;

// Queues re-checks that are due, most important and most overdue first, keeping at most one day's
// worth of re-checks waiting so the queue never balloons. Runs at most hourly per user.
export async function planRechecks(t: Db, userId: string, dailyCap: number, force = false): Promise<number> {
  if (!force) {
    const last = (await t.query<{ at: Date | null }>("select last_recheck_plan_at as at from linkedin_accounts where user_id = $1", [userId]))[0]?.at;
    if (last && Date.now() - last.getTime() < PLAN_EVERY_MS) return 0;
  }
  await t.query("update linkedin_accounts set last_recheck_plan_at = now() where user_id = $1", [userId]);
  const waiting = (await t.query<{ n: number }>(
    "select count(*)::int as n from refresh_jobs where user_id = $1 and status in ('queued','leased') and reason = 'stale'",
    [userId],
  ))[0].n;
  const room = Math.max(0, dailyCap - waiting);
  if (!room) return 0;
  const rows = await t.query<{ n: number }>(
    `${tieredSql()}
     , picked as (
       select * from tiered x
        where x.fetched_at < now() - (x.every_days || ' days')::interval
          and not exists (select 1 from refresh_jobs j where j.contact_id = x.contact_id and j.status in ('queued','leased'))
        order by x.priority desc, x.fetched_at asc
        limit $2
     ), ins as (
       insert into refresh_jobs (user_id, contact_id, lookup_id, reason, priority)
       select user_id, contact_id, lookup_id, 'stale', priority from picked
       on conflict do nothing
       returning 1
     )
     select count(*)::int as n from ins`,
    [userId, room],
  );
  return rows[0]?.n ?? 0;
}

export interface RecheckSummary {
  tiers: { tier: RecheckTier; label: string; everyDays: number; people: number; due: number }[];
  dueNow: number;
}

export async function recheckSummary(d: Db, userId: string): Promise<RecheckSummary> {
  const rows = await d.query<{ tier: RecheckTier; people: number; due: number }>(
    `${tieredSql()}
     select tier, count(*)::int as people,
            count(*) filter (where fetched_at < now() - (every_days || ' days')::interval)::int as due
       from tiered group by tier`,
    [userId],
  );
  const by = new Map(rows.map((r) => [r.tier, r]));
  const tiers = recheckTiers().map((t) => ({ tier: t.tier, label: t.label, everyDays: t.everyDays, people: by.get(t.tier)?.people ?? 0, due: by.get(t.tier)?.due ?? 0 }));
  return { tiers, dueNow: tiers.reduce((a, t) => a + t.due, 0) };
}

// When this person's next re-check falls due (null if they've never been fetched).
export async function nextRecheck(d: Db, userId: string, contactId: string): Promise<{ tier: RecheckTier; dueAt: Date } | null> {
  const r = (await d.query<{ tier: RecheckTier; due_at: Date }>(
    `${tieredSql()} select tier, fetched_at + (every_days || ' days')::interval as due_at from tiered where contact_id = $2`,
    [userId, contactId],
  ))[0];
  return r ? { tier: r.tier, dueAt: r.due_at } : null;
}
