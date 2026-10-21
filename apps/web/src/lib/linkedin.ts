import {
  DEFAULT_VOYAGER,
  SOURCE_PRIORITY,
  diffField,
  linkedInFields,
  type ConnectionsPage,
  type FieldName,
  type JobFailReason,
  type LinkedInProfile,
  type VoyagerConfig,
} from "@mesh/core";
import { rehostAvatar } from "./avatars";
import { ensureLinkedInContact, queueRefresh } from "./contacts";
import { db, one, type Db } from "./db";
import { captureVoyager, env, mockVoyager } from "./env";
import { HttpError } from "./http";
import { rebuildContactProfile } from "./profiles";
import { planRechecks } from "./recheck";
import { clampDailyCap, settings } from "./settings";
import { dayKey, storedTimeZone } from "./time";

// The server owns every safety limit (spacing, daily caps, back-off) so a buggy or modified extension
// cannot make a user's LinkedIn account burst requests.
const LEASE_MS = 2 * 60_000;
// Limits come from lib/settings.ts (environment, with hard bounds).

export function voyagerConfig(): VoyagerConfig {
  return mockVoyager()
    ? // Fixtures can't be throttled, so the mock runs fast to keep local testing quick.
      { ...DEFAULT_VOYAGER, spacingMs: 5_000, jitterMs: 1_000, sectionGapMs: 300, base: `${env().APP_BASE_URL}/api/dev/voyager`, requireSession: false, capture: captureVoyager() }
    : {
        ...DEFAULT_VOYAGER,
        spacingMs: settings().LINKEDIN_SPACING_MS,
        jitterMs: settings().LINKEDIN_JITTER_MS,
        sectionGapMs: settings().LINKEDIN_SECTION_GAP_MS,
        base: "https://www.linkedin.com",
        requireSession: true,
        capture: captureVoyager(),
      };
}

export type AccountState = "connected" | "needs_auth";

// Every account starts with the configured default daily cap.
export async function ensureLinkedInAccount(d: Db, userId: string) {
  await d.query("insert into linkedin_accounts (user_id, daily_cap) values ($1, $2) on conflict do nothing", [userId, settings().LINKEDIN_DEFAULT_DAILY_CAP]);
}

export async function reportStatus(userId: string, state: AccountState) {
  const d = await db();
  await ensureLinkedInAccount(d, userId);
  // A rate-limit pause outlives a "connected" report; only time clears it.
  await d.query(
    `update linkedin_accounts set
       status = case when $2 = 'needs_auth' then 'needs_auth'
                     when status = 'rate_limited' and paused_until > now() then status
                     else 'connected' end,
       updated_at = now()
     where user_id = $1`,
    [userId, state],
  );
}

interface Account {
  status: string;
  paused_until: Date | null;
  last_lease_at: Date | null;
  profiles_fetched_today: number;
  connections_pages_today: number;
  daily_cap: number;
  cap_day: string | null;
  connections_cursor: number;
  connections_sync_started_at: Date | null;
  connections_sync_requested: boolean;
  last_connections_sync_at: Date | null;
  user_paused: boolean;
}

export type Work = { kind: "profile"; id: string; slug: string } | { kind: "connections"; start: number };
export type LeaseResult =
  | { work: Work; waitMs: 0 }
  | { work: null; waitMs: number; reason: "idle" | "spacing" | "paused" | "needs_auth" | "daily_cap" | "wrong_account" };

function connectionsDue(a: Account, now: number) {
  return (
    a.connections_sync_started_at !== null ||
    a.connections_sync_requested ||
    !a.last_connections_sync_at ||
    now - a.last_connections_sync_at.getTime() > settings().CONNECTIONS_SYNC_HOURS * 3_600_000
  );
}

// Hands the extension its next piece of work, in this order: a profile the user asked for,
// the connections sync when it's due, then background profile refreshes (imports, stale profiles).
export async function lease(userId: string, deviceId: string): Promise<LeaseResult> {
  const d = await db();
  return d.tx(async (t) => {
    await ensureLinkedInAccount(t, userId);
    // Expired leases go back to the queue (a closed laptop mid-fetch).
    await t.query(
      "update refresh_jobs set status = 'queued', leased_until = null where user_id = $1 and status = 'leased' and leased_until < now()",
      [userId],
    );
    const a = (await one<Account>(
      t,
      `select status, paused_until, last_lease_at, profiles_fetched_today, connections_pages_today, daily_cap,
              to_char(cap_day, 'YYYY-MM-DD') as cap_day, connections_cursor, connections_sync_started_at,
              connections_sync_requested, last_connections_sync_at, user_paused
         from linkedin_accounts where user_id = $1 for update`,
      [userId],
    ))!;
    const now = Date.now();
    if (a.status === "needs_auth") return { work: null, waitMs: 60_000, reason: "needs_auth" };
    if (await deviceOnWrongAccount(t, userId, deviceId)) return { work: null, waitMs: 60_000, reason: "wrong_account" };
    if (a.user_paused) return { work: null, waitMs: 60_000, reason: "paused" };
    if (a.paused_until && a.paused_until.getTime() > now) {
      return { work: null, waitMs: a.paused_until.getTime() - now, reason: "paused" };
    }
    const spacing = voyagerConfig().spacingMs;
    const since = a.last_lease_at ? now - a.last_lease_at.getTime() : Infinity;
    if (since < spacing) return { work: null, waitMs: spacing - since, reason: "spacing" };

    // The daily limits reset at midnight in the user's time zone.
    const today = dayKey(await storedTimeZone(t, userId));
    const profilesUsed = a.cap_day === today ? a.profiles_fetched_today : 0;
    const pagesUsed = a.cap_day === today ? a.connections_pages_today : 0;
    const cap = clampDailyCap(a.daily_cap); // never above the configured maximum, whatever is stored
    const profilesLeft = profilesUsed < cap;
    const stamp = (profiles: number, pages: number) =>
      t.query(
        `update linkedin_accounts set last_lease_at = now(), cap_day = $2::date, profiles_fetched_today = $3,
                connections_pages_today = $4, updated_at = now() where user_id = $1`,
        [userId, today, profiles, pages],
      );

    // Highest priority first (a fetch you asked for 100, close re-checks 80, active 60, first imports 50,
    // retries 30, everyone else's re-check 20), oldest first within a priority.
    const takeJob = (userOnly: boolean) =>
      one<{ id: string; slug: string }>(
        t,
        `update refresh_jobs j set status = 'leased', leased_until = now() + ($3 || ' milliseconds')::interval,
                device_id = $2, attempts = attempts + 1, updated_at = now()
           from lookups l
          where j.id = (select id from refresh_jobs where user_id = $1 and status = 'queued' and ($4 = false or reason = 'user')
                         order by priority desc, created_at limit 1 for update skip locked)
            and l.id = j.lookup_id
          returning j.id, l.match_key as slug`,
        [userId, deviceId, String(LEASE_MS), userOnly],
      );

    if (profilesLeft) {
      const job = await takeJob(true);
      if (job) {
        await stamp(profilesUsed + 1, pagesUsed);
        return { work: { kind: "profile", ...job }, waitMs: 0 };
      }
    }
    if (connectionsDue(a, now) && pagesUsed < settings().CONNECTIONS_PAGES_PER_DAY) {
      await t.query(
        `update linkedin_accounts set
                connections_new_last_sync = case when connections_sync_started_at is null then 0 else connections_new_last_sync end,
                connections_sync_started_at = coalesce(connections_sync_started_at, now()),
                connections_sync_requested = false where user_id = $1`,
        [userId],
      );
      await stamp(profilesUsed, pagesUsed + 1);
      return { work: { kind: "connections", start: a.connections_cursor }, waitMs: 0 };
    }
    if (!profilesLeft) return { work: null, waitMs: msUntilUtcMidnight(), reason: "daily_cap" };
    // Queue any re-checks that have fallen due (hourly at most), then take the best job.
    await planRechecks(t, userId, cap);
    const job = await takeJob(false);
    if (!job) return { work: null, waitMs: 60_000, reason: "idle" };
    await stamp(profilesUsed + 1, pagesUsed);
    return { work: { kind: "profile", ...job }, waitMs: 0 };
  });
}

function msUntilUtcMidnight() {
  const n = new Date();
  return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1) - n.getTime();
}

// ───────────── writing LinkedIn data ─────────────

// Writes source rows for one identifier and logs what changed. Callers rebuild the profile afterwards.
async function writeLinkedInFields(t: Db, userId: string, contactId: string, lookupId: string, fields: Partial<Record<FieldName, unknown>>) {
  for (const [field, value] of Object.entries(fields) as [FieldName, unknown][]) {
    const prev = await one<{ value: unknown }>(
      t,
      "select value from lookup_enrichment where lookup_id = $1 and field_name = $2 and source = 'linkedin_ext' and composite_key = ''",
      [lookupId, field],
    );
    for (const c of diffField(field, prev?.value, value)) {
      await t.query(
        `insert into enrichment_changelog (user_id, contact_id, lookup_id, field_name, source, composite_key, old_value, new_value, kind, is_notable)
         values ($1,$2,$3,$4,'linkedin_ext',$5,$6::jsonb,$7::jsonb,$8,$9)`,
        [userId, contactId, lookupId, c.field_name, c.composite_key, JSON.stringify(c.old_value), JSON.stringify(c.new_value), c.kind, c.is_notable],
      );
    }
    await t.query(
      `insert into lookup_enrichment (user_id, lookup_id, field_name, value, source, priority, fetched_at)
       values ($1,$2,$3,$4::jsonb,'linkedin_ext',$5, now())
       on conflict (lookup_id, field_name, source, composite_key)
       do update set value = excluded.value, fetched_at = now(), updated_at = now()`,
      [userId, lookupId, field, JSON.stringify(value), SOURCE_PRIORITY.linkedin_ext],
    );
  }
}

interface LeasedJob {
  id: string;
  contact_id: string;
  lookup_id: string;
  attempts: number;
}

async function leasedJob(t: Db, userId: string, deviceId: string, jobId: string): Promise<LeasedJob> {
  const job = await one<LeasedJob>(
    t,
    "select id, contact_id, lookup_id, attempts from refresh_jobs where id = $1 and user_id = $2 and device_id = $3 and status = 'leased' for update",
    [jobId, userId, deviceId],
  );
  if (!job) throw new HttpError(409, "job_not_leased");
  return job;
}

// Writes one fetched LinkedIn profile: source rows, changelog, rebuilt profile, finished job.
export async function applyProfileResult(userId: string, deviceId: string, jobId: string, profile: LinkedInProfile) {
  const d = await db();
  // Fetch the photo before the transaction so a slow CDN never holds row locks.
  const pre = await one<{ id: string }>(d, "select id from refresh_jobs where id = $1 and user_id = $2 and device_id = $3 and status = 'leased'", [jobId, userId, deviceId]);
  if (!pre) throw new HttpError(409, "job_not_leased");
  const avatarId = profile.avatar_url ? await rehostAvatar(userId, profile.avatar_url) : null;

  await d.tx(async (t) => {
    const job = await leasedJob(t, userId, deviceId, jobId);
    const fields = linkedInFields(profile);
    if (avatarId) fields.avatar_url = `/api/avatars/${avatarId}`;
    else delete fields.avatar_url; // never store LinkedIn's expiring CDN URL

    if (profile.member_id) {
      await t.query("update lookups set linkedin_member_id = $1, updated_at = now() where id = $2 and user_id = $3", [
        profile.member_id,
        job.lookup_id,
        userId,
      ]);
    }
    await writeLinkedInFields(t, userId, job.contact_id, job.lookup_id, fields);
    // Skills aren't diffed into the feed (they churn); kept as one list next to the other LinkedIn fields.
    if (profile.skills) {
      await t.query(
        `insert into lookup_enrichment (user_id, lookup_id, field_name, value, source, priority, fetched_at)
         values ($1,$2,'skills',$3::jsonb,'linkedin_ext',$4, now())
         on conflict (lookup_id, field_name, source, composite_key)
         do update set value = excluded.value, fetched_at = now(), updated_at = now()`,
        [userId, job.lookup_id, JSON.stringify(profile.skills), SOURCE_PRIORITY.linkedin_ext],
      );
    }

    const partial = Object.values(profile.partial_sections).some(Boolean);
    const wasPartial = (await one<{ linkedin_partial: boolean }>(t, "select linkedin_partial from contact_profiles where contact_id = $1", [job.contact_id]))?.linkedin_partial;
    await rebuildContactProfile(t, userId, job.contact_id, { linkedinFetched: true, linkedinPartial: partial });
    await t.query("update refresh_jobs set status = 'done', error = null, finished_at = now(), updated_at = now() where id = $1", [job.id]);
    // A section that failed gets one more try later; twice in a row and it waits for the stale refresh.
    if (partial && !wasPartial) await queueRefresh(t, userId, job.contact_id, "stale");
    await t.query(
      "update linkedin_accounts set status = 'connected', consecutive_rate_limits = 0, updated_at = now() where user_id = $1",
      [userId],
    );
  });
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

// One page of the user's connections: every person becomes (or updates) a contact, gets a LinkedIn
// connection edge, and is queued for a full profile refresh if they've never had one.
export async function importConnectionsPage(userId: string, deviceId: string, page: ConnectionsPage): Promise<{ created: number; done: boolean }> {
  const d = await db();
  if (await deviceOnWrongAccount(d, userId, deviceId)) throw new HttpError(409, "wrong_linkedin_account");
  const acct = await one<{ connections_cursor: number; connections_sync_started_at: Date | null }>(
    d,
    "select connections_cursor, connections_sync_started_at from linkedin_accounts where user_id = $1",
    [userId],
  );
  if (!acct?.connections_sync_started_at || acct.connections_cursor !== page.start) throw new HttpError(409, "unexpected_page");

  // Photos first, outside the transaction.
  const avatars = await mapLimit(page.records, 4, (r) => (r.avatar_url ? rehostAvatar(userId, r.avatar_url) : Promise.resolve(null)));

  return d.tx(async (t) => {
    const a = (await one<{ connections_cursor: number; last_connections_sync_at: Date | null; auto_refresh_profiles: boolean; connections_fetched: number }>(
      t,
      "select connections_cursor, last_connections_sync_at, auto_refresh_profiles, connections_fetched from linkedin_accounts where user_id = $1 for update",
      [userId],
    ))!;
    if (a.connections_cursor !== page.start) throw new HttpError(409, "unexpected_page");

    let created = 0;
    for (const [i, r] of page.records.entries()) {
      const { contactId, lookupId, isNew } = await ensureLinkedInContact(t, userId, r.username, r.member_id, "linkedin_ext");
      if (isNew) created++;
      await t.query(
        `insert into social_edges (user_id, lookup_id, platform, is_connection, connected_at)
         values ($1, $2, 'linkedin', true, $3)
         on conflict (user_id, lookup_id, platform)
         do update set is_connection = true, connected_at = coalesce(excluded.connected_at, social_edges.connected_at), updated_at = now()`,
        [userId, lookupId, r.connected_at],
      );
      const fields: Partial<Record<FieldName, unknown>> = {};
      if (r.first_name) fields.first_name = r.first_name;
      if (r.last_name) fields.last_name = r.last_name;
      if (r.headline) fields.headline = r.headline;
      if (avatars[i]) fields.avatar_url = `/api/avatars/${avatars[i]}`;
      await writeLinkedInFields(t, userId, contactId, lookupId, fields);
      await rebuildContactProfile(t, userId, contactId);
      const fetched = await one(t, "select 1 from contact_profiles where contact_id = $1 and linkedin_fetched_at is not null", [contactId]);
      if (!fetched && a.auto_refresh_profiles) await queueRefresh(t, userId, contactId, "import");
    }

    // A first sync reads everything; later syncs stop at the first page with nobody new (newest first).
    const incremental = a.last_connections_sync_at !== null;
    const done = page.last_page || (incremental && created === 0);
    const fetched = page.start + page.records.length;
    if (done) {
      await t.query(
        `update linkedin_accounts set connections_cursor = 0, connections_sync_started_at = null,
                last_connections_sync_at = now(), connections_new_last_sync = coalesce(connections_new_last_sync, 0) + $2,
                connections_fetched = greatest(connections_fetched, $3),
                connections_total = coalesce($4, connections_total), status = 'connected', consecutive_rate_limits = 0,
                updated_at = now()
          where user_id = $1`,
        [userId, created, incremental ? a.connections_fetched : fetched, page.total],
      );
    } else {
      await t.query(
        `update linkedin_accounts set connections_cursor = connections_cursor + $2,
                connections_new_last_sync = coalesce(connections_new_last_sync, 0) + $5,
                connections_fetched = greatest(connections_fetched, $3), connections_total = coalesce($4, connections_total),
                status = 'connected', consecutive_rate_limits = 0, updated_at = now()
          where user_id = $1`,
        [userId, voyagerConfig().connections.pageSize, fetched, page.total, created],
      );
    }
    return { created, done };
  });
}

// ───────────── failures ─────────────

async function accountFailure(t: Db, userId: string, reason: JobFailReason) {
  if (reason === "logged_out") {
    await t.query("update linkedin_accounts set status = 'needs_auth', updated_at = now() where user_id = $1", [userId]);
  } else if (reason === "rate_limited") {
    await t.query(
      `update linkedin_accounts set status = 'rate_limited', consecutive_rate_limits = consecutive_rate_limits + 1,
              paused_until = now() + (least($2::bigint * power(2, consecutive_rate_limits)::bigint, $3::bigint) || ' milliseconds')::interval,
              updated_at = now() where user_id = $1`,
      [userId, settings().RATE_LIMIT_PAUSE_MINUTES * 60_000, settings().RATE_LIMIT_MAX_PAUSE_MINUTES * 60_000],
    );
  }
}

export async function applyFailure(userId: string, deviceId: string, jobId: string, reason: JobFailReason, detail: string) {
  const d = await db();
  await d.tx(async (t) => {
    const job = await leasedJob(t, userId, deviceId, jobId);
    const requeue = () =>
      t.query("update refresh_jobs set status = 'queued', leased_until = null, error = $2, updated_at = now() where id = $1", [job.id, detail]);
    const fail = () =>
      t.query("update refresh_jobs set status = 'failed', error = $2, finished_at = now(), updated_at = now() where id = $1", [job.id, detail]);

    if (reason === "logged_out" || reason === "rate_limited") {
      // The job is fine; the session isn't. Keep it queued for later.
      await requeue();
      await accountFailure(t, userId, reason);
    } else if (reason === "not_found" || job.attempts >= 3) {
      await fail();
    } else {
      await requeue();
    }
  });
}

// A failed connections page keeps its cursor, so the sync resumes where it stopped.
export async function applyConnectionsFailure(userId: string, reason: JobFailReason, detail: string) {
  const d = await db();
  await d.tx(async (t) => {
    await accountFailure(t, userId, reason);
    if (reason === "error" || reason === "not_found") console.warn("[connections] page failed:", detail);
  });
}

export async function requestConnectionsSync(userId: string) {
  const d = await db();
  await ensureLinkedInAccount(d, userId);
  await d.query("update linkedin_accounts set connections_sync_requested = true, updated_at = now() where user_id = $1", [userId]);
}

export async function setAutoRefresh(userId: string, on: boolean) {
  const d = await db();
  await d.query("update linkedin_accounts set auto_refresh_profiles = $2, updated_at = now() where user_id = $1", [userId, on]);
  if (!on) await d.query("delete from refresh_jobs where user_id = $1 and status = 'queued' and reason = 'import'", [userId]);
}

export async function setUserPaused(userId: string, paused: boolean) {
  const d = await db();
  await ensureLinkedInAccount(d, userId);
  await d.query("update linkedin_accounts set user_paused = $2, updated_at = now() where user_id = $1", [userId, paused]);
}

export async function setDailyCap(userId: string, cap: number) {
  const d = await db();
  await ensureLinkedInAccount(d, userId);
  await d.query("update linkedin_accounts set daily_cap = $2, updated_at = now() where user_id = $1", [userId, clampDailyCap(cap)]);
}

// ───────────── which LinkedIn account ─────────────

export interface LinkedInIdentity {
  memberId: string | null;
  slug: string;
  name: string | null;
}

const sameMember = (a: { memberId: string | null; slug: string | null }, b: { memberId: string | null; slug: string | null }) =>
  a.memberId && b.memberId ? a.memberId === b.memberId : Boolean(a.slug) && a.slug === b.slug;
const label = (name: string | null, slug: string | null) => (name ? `${name} (@${slug})` : `@${slug}`);

// Records who this device is signed in to LinkedIn as. The first identity seen binds the workspace to that
// LinkedIn account; a device signed in as anyone else is told so and gets no work until it switches back
// (or the user switches the workspace's account in Runs).
export async function recordIdentity(userId: string, deviceId: string, me: LinkedInIdentity | null) {
  if (!me) return null;
  const d = await db();
  await ensureLinkedInAccount(d, userId);
  await d.query(
    `update extension_devices set linkedin_member_id = $2, linkedin_slug = $3, linkedin_name = $4, linkedin_seen_at = now()
      where id = $1`,
    [deviceId, me.memberId, me.slug, me.name],
  );
  const a = (await one<{ bound_member_id: string | null; bound_slug: string | null; bound_name: string | null; rejected_member_id: string | null; rejected_slug: string | null }>(
    d,
    "select bound_member_id, bound_slug, bound_name, rejected_member_id, rejected_slug from linkedin_accounts where user_id = $1",
    [userId],
  ))!;
  const it = { memberId: me.memberId, slug: me.slug };
  if (!a.bound_slug) {
    if (a.rejected_slug && sameMember(it, { memberId: a.rejected_member_id, slug: a.rejected_slug })) {
      return { signedInAs: label(me.name, me.slug), expected: "a different LinkedIn account (you switched away from this one)" };
    }
    await d.query(
      `update linkedin_accounts set bound_member_id = $2, bound_slug = $3, bound_name = $4, bound_at = now(), member_id = $2
        where user_id = $1 and bound_slug is null`,
      [userId, me.memberId, me.slug, me.name],
    );
    return null;
  }
  return sameMember(it, { memberId: a.bound_member_id, slug: a.bound_slug })
    ? null
    : { signedInAs: label(me.name, me.slug), expected: label(a.bound_name, a.bound_slug) };
}

// A device gets work only once it has said which LinkedIn account it's signed in as, and only if that's
// the workspace's account (or, before any account is linked, not the one you switched away from).
export async function deviceOnWrongAccount(t: Db, userId: string, deviceId: string): Promise<boolean> {
  const r = await one<{ bound_member_id: string | null; bound_slug: string | null; rejected_member_id: string | null; rejected_slug: string | null; member_id: string | null; slug: string | null }>(
    t,
    `select a.bound_member_id, a.bound_slug, a.rejected_member_id, a.rejected_slug,
            e.linkedin_member_id as member_id, e.linkedin_slug as slug
       from linkedin_accounts a join extension_devices e on e.user_id = a.user_id and e.id = $2
      where a.user_id = $1`,
    [userId, deviceId],
  );
  if (!r || !r.slug) return true; // not reported yet: it will on its next check, within a minute
  const it = { memberId: r.member_id, slug: r.slug };
  if (!r.bound_slug) return Boolean(r.rejected_slug) && sameMember(it, { memberId: r.rejected_member_id, slug: r.rejected_slug });
  return !sameMember(it, { memberId: r.bound_member_id, slug: r.bound_slug });
}

// Unbinds the workspace from its LinkedIn account and removes what that account imported: contacts that
// came from its connections list (with their notes and history), their sync jobs and feed state.
// Contacts you added yourself stay. The next device to report an account binds the workspace again.
export async function switchLinkedInAccount(userId: string): Promise<{ removed: number }> {
  const d = await db();
  return d.tx(async (t) => {
    const removed = await t.query<{ id: string }>(
      `delete from contacts c where c.user_id = $1
          and exists (select 1 from contact_lookups cl where cl.contact_id = c.id and cl.source = 'linkedin_ext')
          and not exists (select 1 from contact_lookups cl where cl.contact_id = c.id and cl.source <> 'linkedin_ext')
        returning c.id`,
      [userId],
    );
    await t.query(
      `delete from lookups l where l.user_id = $1 and l.type = 'linkedin'
          and not exists (select 1 from contact_lookups cl where cl.lookup_id = l.id)`,
      [userId],
    );
    await t.query("delete from social_edges where user_id = $1", [userId]);
    await t.query("delete from feed_item_state where user_id = $1", [userId]);
    await t.query("delete from refresh_jobs where user_id = $1 and status in ('queued','leased') and reason <> 'user'", [userId]);
    await t.query(
      `update linkedin_accounts set rejected_member_id = bound_member_id, rejected_slug = bound_slug,
              bound_member_id = null, bound_slug = null, bound_name = null, bound_at = null, member_id = null,
              connections_cursor = 0, connections_sync_started_at = null, connections_sync_requested = true,
              last_connections_sync_at = null, connections_total = null, connections_fetched = 0, connections_new_last_sync = null,
              status = 'connected', paused_until = null, consecutive_rate_limits = 0, updated_at = now()
        where user_id = $1`,
      [userId],
    );
    await t.query(
      "update extension_devices set linkedin_member_id = null, linkedin_slug = null, linkedin_name = null where user_id = $1",
      [userId],
    );
    return { removed: removed.length };
  });
}

// Lifts LinkedIn's pause early. The rate-limit count is kept, so if LinkedIn refuses again the next
// pause is longer, not reset.
export async function retryNow(userId: string) {
  const d = await db();
  await d.query(
    "update linkedin_accounts set paused_until = null, status = case when status = 'rate_limited' then 'connected' else status end, updated_at = now() where user_id = $1",
    [userId],
  );
}
