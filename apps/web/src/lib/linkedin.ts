import {
  DEFAULT_VOYAGER,
  SOURCE_PRIORITY,
  diffField,
  hasEliteInstitute,
  linkedInFields,
  type ConnectionsPage,
  type FieldName,
  type JobFailReason,
  type LinkedInProfile,
  type VoyagerConfig,
} from "@mesh/core";
import { rehostAvatar } from "./avatars";
import { ensureLinkedInContacts, queueRefresh, queueRefreshes } from "./contacts";
import { db, one, type Db } from "./db";
import { captureVoyager, env, mockVoyager } from "./env";
import { HttpError } from "./http";
import { rebuildContactProfile, rebuildContactProfiles } from "./profiles";
import { planRechecks } from "./recheck";
import { cookieCryptoConfigured, encryptCookie } from "./session-crypto";
import { clampDailyCap, settings } from "./settings";
import { dayKey, startOfDay, storedTimeZone } from "./time";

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
  vm_stood_down_until: Date | null;
}

// light: a re-check of someone whose full profile is recent. The agent then asks LinkedIn for the top card and
// experience only (2 requests, not 4). Agents that predate this ignore the flag and fetch everything.
export type Work = { kind: "profile"; id: string; slug: string; light?: boolean } | { kind: "connections"; start: number };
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
// isVm: the caller is the server-side VM runner (datacenter IP), not the user's Mac. The VM paces slower, skips
// the wrong-account gate (it uses the user's own stored cookie), and respects its own stand-down window.
export async function lease(userId: string, deviceId: string, isVm = false): Promise<LeaseResult> {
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
              connections_sync_requested, last_connections_sync_at, user_paused, vm_stood_down_until
         from linkedin_accounts where user_id = $1 for update`,
      [userId],
    ))!;
    const now = Date.now();
    if (a.status === "needs_auth") return { work: null, waitMs: 60_000, reason: "needs_auth" };
    // The VM uses the user's own stored cookie, so it can't be on the wrong account; only the Mac is gated here.
    if (!isVm && (await deviceOnWrongAccount(t, userId, deviceId))) return { work: null, waitMs: 60_000, reason: "wrong_account" };
    if (a.user_paused) return { work: null, waitMs: 60_000, reason: "paused" };
    if (a.paused_until && a.paused_until.getTime() > now) {
      return { work: null, waitMs: a.paused_until.getTime() - now, reason: "paused" };
    }
    // After a datacenter-IP flag, the VM stands down and leaves this user to the Mac; the Mac ignores this gate.
    if (isVm && a.vm_stood_down_until && a.vm_stood_down_until.getTime() > now) {
      return { work: null, waitMs: a.vm_stood_down_until.getTime() - now, reason: "paused" };
    }
    const spacing = isVm ? settings().LINKEDIN_VM_SPACING_MS : voyagerConfig().spacingMs;
    const since = a.last_lease_at ? now - a.last_lease_at.getTime() : Infinity;
    if (since < spacing) return { work: null, waitMs: spacing - since, reason: "spacing" };

    // The daily limits reset at midnight in the user's time zone.
    const tz = await storedTimeZone(t, userId);
    const today = dayKey(tz);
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
    const takeJob = async (userOnly: boolean): Promise<{ id: string; slug: string; light?: boolean } | null> => {
      const j = await one<{ id: string; slug: string; reason: string; contact_id: string; lookup_id: string }>(
        t,
        `update refresh_jobs j set status = 'leased', leased_until = now() + ($3 || ' milliseconds')::interval,
                device_id = $2, attempts = attempts + 1, updated_at = now()
           from lookups l
          where j.id = (select id from refresh_jobs where user_id = $1 and status = 'queued' and ($4 = false or reason = 'user')
                         order by priority desc, created_at limit 1 for update skip locked)
            and l.id = j.lookup_id
          returning j.id, l.match_key as slug, j.reason, j.contact_id, j.lookup_id`,
        [userId, deviceId, String(LEASE_MS), userOnly],
      );
      if (!j) return null;
      // A fetch is light (top card + experience only, no education) when we don't need the education section:
      //  - the headline already names an elite institute (a "flexer"), so education adds nothing we want, OR
      //  - education was fetched recently (within RECHECK_FULL_DAYS) on a complete profile.
      // This applies to scheduled re-checks ('stale') and first imports ('import'); a user-requested refresh
      // ('user') always fetches in full. Flexers therefore cost 2 requests even on their first fetch.
      const info = await one<{ headline: string | null; edu_recent: boolean }>(
        t,
        `select p.headline,
                (p.linkedin_fetched_at is not null and not coalesce(p.linkedin_partial, false)
                 and exists (select 1 from lookup_enrichment e
                              where e.lookup_id = $2 and e.field_name = 'education' and e.source = 'linkedin_ext'
                                and e.composite_key = '' and e.fetched_at > now() - ($3 || ' days')::interval)) as edu_recent
           from contact_profiles p where p.contact_id = $1`,
        [j.contact_id, j.lookup_id, String(settings().RECHECK_FULL_DAYS)],
      );
      const light = (j.reason === "stale" || j.reason === "import") && (hasEliteInstitute(info?.headline) || Boolean(info?.edu_recent));
      return { id: j.id, slug: j.slug, ...(light ? { light: true } : {}) };
    };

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
    if (!profilesLeft) return { work: null, waitMs: msUntilLocalMidnight(tz), reason: "daily_cap" };
    // Queue any re-checks that have fallen due (hourly at most), then take the best job.
    await planRechecks(t, userId, cap);
    const job = await takeJob(false);
    if (!job) return { work: null, waitMs: 60_000, reason: "idle" };
    await stamp(profilesUsed + 1, pagesUsed);
    return { work: { kind: "profile", ...job }, waitMs: 0 };
  });
}

function msUntilLocalMidnight(tz: string) {
  const now = Date.now();
  // Start of tomorrow in the user's zone (startOfDay handles DST); fall back to ~1h if anything looks off.
  const next = startOfDay(tz, new Date(now + 86_400_000)).getTime();
  return next > now ? next - now : 3_600_000;
}

// ───────────── writing LinkedIn data ─────────────

// Writes source rows for one identifier and logs what changed. Returns the number of changelog entries recorded
// (0 = nothing changed). Callers rebuild the profile afterwards.
async function writeLinkedInFields(t: Db, userId: string, contactId: string, lookupId: string, fields: Partial<Record<FieldName, unknown>>): Promise<number> {
  return writeLinkedInFieldsBulk(t, userId, [{ contactId, lookupId, fields }]);
}

// The same for many identifiers in three queries (previous values, changelog, new values), whatever the count:
// on a hosted server every query is a round trip to the database.
async function writeLinkedInFieldsBulk(
  t: Db,
  userId: string,
  items: { contactId: string; lookupId: string; fields: Partial<Record<FieldName, unknown>> }[],
): Promise<number> {
  const work = items.filter((i) => Object.keys(i.fields).length);
  if (!work.length) return 0;
  const names = [...new Set(work.flatMap((i) => Object.keys(i.fields)))];
  const prev = await t.query<{ lookup_id: string; field_name: string; value: unknown }>(
    `select lookup_id, field_name, value from lookup_enrichment
      where lookup_id = any($1::uuid[]) and field_name = any($2::text[]) and source = 'linkedin_ext' and composite_key = ''`,
    [work.map((i) => i.lookupId), names],
  );
  const before = new Map(prev.map((r) => [`${r.lookup_id}|${r.field_name}`, r.value]));

  const log = { contact: [] as string[], lookup: [] as string[], field: [] as string[], key: [] as string[], old: [] as string[], new: [] as string[], kind: [] as string[], notable: [] as boolean[] };
  const set = { lookup: [] as string[], field: [] as string[], value: [] as string[] };
  const seen = new Set<string>();
  for (const i of work) {
    for (const [field, value] of Object.entries(i.fields) as [FieldName, unknown][]) {
      const k = `${i.lookupId}|${field}`;
      if (seen.has(k)) continue; // the same person twice on a page: the first wins, as one upsert row must
      seen.add(k);
      for (const c of diffField(field, before.has(k) ? before.get(k) : undefined, value)) {
        log.contact.push(i.contactId);
        log.lookup.push(i.lookupId);
        log.field.push(c.field_name);
        log.key.push(c.composite_key);
        log.old.push(JSON.stringify(c.old_value));
        log.new.push(JSON.stringify(c.new_value));
        log.kind.push(c.kind);
        log.notable.push(c.is_notable);
      }
      set.lookup.push(i.lookupId);
      set.field.push(field);
      set.value.push(JSON.stringify(value));
    }
  }
  if (log.contact.length) {
    await t.query(
      `insert into enrichment_changelog (user_id, contact_id, lookup_id, field_name, source, composite_key, old_value, new_value, kind, is_notable)
       select $1, x.contact, x.lookup, x.field, 'linkedin_ext', x.key, x.old::jsonb, x.new::jsonb, x.kind, x.notable::boolean
         from unnest($2::uuid[], $3::uuid[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[])
              as x(contact, lookup, field, key, old, new, kind, notable)`,
      [userId, log.contact, log.lookup, log.field, log.key, log.old, log.new, log.kind, log.notable.map(String)],
    );
  }
  await t.query(
    `insert into lookup_enrichment (user_id, lookup_id, field_name, value, source, priority, fetched_at)
     select $1, x.lookup, x.field, x.value::jsonb, 'linkedin_ext', $5, now()
       from unnest($2::uuid[], $3::text[], $4::text[]) as x(lookup, field, value)
     on conflict (lookup_id, field_name, source, composite_key)
     do update set value = excluded.value, fetched_at = now(), updated_at = now()`,
    [userId, set.lookup, set.field, set.value, SOURCE_PRIORITY.linkedin_ext],
  );
  return log.contact.length;
}

interface LeasedJob {
  id: string;
  contact_id: string;
  lookup_id: string;
  attempts: number;
  reason: string;
}

async function leasedJob(t: Db, userId: string, deviceId: string, jobId: string): Promise<LeasedJob> {
  const job = await one<LeasedJob>(
    t,
    "select id, contact_id, lookup_id, attempts, reason from refresh_jobs where id = $1 and user_id = $2 and device_id = $3 and status = 'leased' for update",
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
    const changed = (await writeLinkedInFields(t, userId, job.contact_id, job.lookup_id, fields)) > 0;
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

    const before = await one<{ linkedin_partial: boolean | null; fetched: boolean }>(
      t,
      "select linkedin_partial, linkedin_fetched_at is not null as fetched from contact_profiles where contact_id = $1",
      [job.contact_id],
    );
    const wasPartial = before?.linkedin_partial;
    // Education is skipped on purpose when the headline flexes an institute, or when a fresh copy is already
    // stored. The server decides this (not the client's `light` flag) so a profile isn't marked incomplete —
    // and re-queued forever — just because education wasn't fetched. Experience missing is always incomplete.
    const eduRecent = Boolean(
      await one(
        t,
        `select 1 from lookup_enrichment e
          where e.lookup_id = $1 and e.field_name = 'education' and e.source = 'linkedin_ext' and e.composite_key = ''
            and e.fetched_at > now() - ($2 || ' days')::interval`,
        [job.lookup_id, String(settings().RECHECK_FULL_DAYS)],
      ),
    );
    const eduIntentionallySkipped = hasEliteInstitute(profile.headline) || eduRecent;
    const eduMissing = profile.partial_sections.education !== false; // skipped, failed, or absent
    const partial = Boolean(profile.partial_sections.experience) || (eduMissing && !eduIntentionallySkipped);
    await rebuildContactProfile(t, userId, job.contact_id, { linkedinFetched: true, linkedinPartial: partial });
    // Adaptive cadence: on a RE-check (the profile was already fetched before), reset the unchanged streak when a
    // field changed, otherwise grow it — recheck.ts widens the re-check interval for profiles that keep coming back
    // unchanged, freeing daily budget for ones that actually move. The first-ever fetch is NOT counted (newly
    // populated fields aren't "changes", so it would otherwise look dormant immediately).
    if (before?.fetched) {
      await t.query(
        changed
          ? "update contact_profiles set unchanged_rechecks = 0 where contact_id = $1"
          : "update contact_profiles set unchanged_rechecks = unchanged_rechecks + 1 where contact_id = $1",
        [job.contact_id],
      );
    }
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
// connection edge, and is queued for a full profile refresh if they've never had one. Done in a fixed number
// of queries for the whole page, because each query is a round trip from the server to the database; photos
// are queued and re-hosted afterwards (rehostPendingAvatars), not inside the import.
export async function importConnectionsPage(userId: string, deviceId: string, page: ConnectionsPage, isVm = false): Promise<{ created: number; done: boolean }> {
  const startedAt = Date.now();
  const d = await db();
  // The VM uses the user's own stored cookie, so it can't be on the wrong account; only the Mac is gated here.
  if (!isVm && (await deviceOnWrongAccount(d, userId, deviceId))) throw new HttpError(409, "wrong_linkedin_account");
  const result = await d.tx(async (t) => {
    const a = (await one<{
      connections_cursor: number;
      connections_sync_started_at: Date | null;
      last_connections_sync_at: Date | null;
      auto_refresh_profiles: boolean;
      connections_fetched: number;
    }>(
      t,
      `select connections_cursor, connections_sync_started_at, last_connections_sync_at, auto_refresh_profiles, connections_fetched
         from linkedin_accounts where user_id = $1 for update`,
      [userId],
    ))!;
    if (!a.connections_sync_started_at || a.connections_cursor !== page.start) throw new HttpError(409, "unexpected_page");

    const records = page.records;
    const people = await ensureLinkedInContacts(t, userId, records.map((r) => ({ slug: r.username, memberId: r.member_id })), "linkedin_ext");
    const created = new Set(people.filter((p) => p.isNew).map((p) => p.contactId)).size;

    if (records.length) {
      await t.query(
        `insert into social_edges (user_id, lookup_id, platform, is_connection, connected_at)
         select distinct on (x.lookup) $1, x.lookup, 'linkedin', true, x.at
           from unnest($2::uuid[], $3::timestamptz[]) as x(lookup, at)
         on conflict (user_id, lookup_id, platform)
         do update set is_connection = true, connected_at = coalesce(excluded.connected_at, social_edges.connected_at), updated_at = now()`,
        [userId, people.map((p) => p.lookupId), records.map((r) => r.connected_at)],
      );
    }
    await writeLinkedInFieldsBulk(
      t,
      userId,
      records.map((r, i) => {
        const fields: Partial<Record<FieldName, unknown>> = {};
        if (r.first_name) fields.first_name = r.first_name;
        if (r.last_name) fields.last_name = r.last_name;
        if (r.headline) fields.headline = r.headline;
        return { contactId: people[i].contactId, lookupId: people[i].lookupId, fields };
      }),
    );
    const contactIds = [...new Set(people.map((p) => p.contactId))];
    await rebuildContactProfiles(t, userId, contactIds);
    if (a.auto_refresh_profiles && contactIds.length) {
      const unfetched = (
        await t.query<{ id: string }>(
          "select c.id from contacts c left join contact_profiles p on p.contact_id = c.id where c.id = any($1::uuid[]) and p.linkedin_fetched_at is null",
          [contactIds],
        )
      ).map((r) => r.id);
      await queueRefreshes(t, userId, unfetched, "import");
    }
    // Photos: LinkedIn's CDN links expire, so they're queued now and re-hosted within the next few requests.
    const withPhoto = records.map((r, i) => ({ url: r.avatar_url, p: people[i] })).filter((x): x is { url: string; p: (typeof people)[number] } => Boolean(x.url));
    if (withPhoto.length) {
      await t.query(
        `insert into pending_avatars (lookup_id, user_id, contact_id, source_url)
         select distinct on (x.lookup) x.lookup, $1, x.contact, x.url
           from unnest($2::uuid[], $3::uuid[], $4::text[]) as x(lookup, contact, url)
         on conflict (lookup_id) do update set source_url = excluded.source_url, attempts = 0, queued_at = now()`,
        [userId, withPhoto.map((x) => x.p.lookupId), withPhoto.map((x) => x.p.contactId), withPhoto.map((x) => x.url)],
      );
    }

    // A first sync reads everything; later syncs stop at the first page with nobody new (newest first).
    const incremental = a.last_connections_sync_at !== null;
    const done = page.last_page || (incremental && created === 0);
    const fetched = page.start + records.length;
    if (done) {
      await t.query(
        `update linkedin_accounts set connections_cursor = 0, connections_sync_started_at = null,
                last_connections_sync_at = now(), connections_new_last_sync = coalesce(connections_new_last_sync, 0) + $2,
                connections_fetched = greatest(connections_fetched, $3),
                connections_total = coalesce($4, connections_total), status = 'connected', consecutive_rate_limits = 0,
                last_connections_page_at = now(), updated_at = now()
          where user_id = $1`,
        [userId, created, incremental ? a.connections_fetched : fetched, page.total],
      );
    } else {
      await t.query(
        `update linkedin_accounts set connections_cursor = connections_cursor + $2,
                connections_new_last_sync = coalesce(connections_new_last_sync, 0) + $5,
                connections_fetched = greatest(connections_fetched, $3), connections_total = coalesce($4, connections_total),
                status = 'connected', consecutive_rate_limits = 0, last_connections_page_at = now(), updated_at = now()
          where user_id = $1`,
        [userId, voyagerConfig().connections.pageSize, fetched, page.total, created],
      );
    }
    return { created, done };
  });
  // Whatever time this request has left goes to the photos just queued: hosted requests get 10 seconds in
  // all, so photo work stops at 7 seconds from the start and the rest follow on the next check-ins.
  const left = 7_000 - (Date.now() - startedAt);
  if (left > 2_000) await rehostPendingAvatars(userId, left).catch((e) => console.warn("[avatars] pending re-host failed:", e instanceof Error ? e.message : e));
  return result;
}

// Re-hosts queued profile photos for a user, a few at a time, until the time budget is used. Called after
// imports and on every lease, so photos follow within minutes without making any single request long.
export async function rehostPendingAvatars(userId: string, budgetMs: number): Promise<number> {
  const until = Date.now() + budgetMs;
  const d = await db();
  let done = 0;
  while (Date.now() < until - 1_500) {
    const batch = await d.query<{ lookup_id: string; contact_id: string; source_url: string }>(
      "select lookup_id, contact_id, source_url from pending_avatars where user_id = $1 order by queued_at limit 6",
      [userId],
    );
    if (!batch.length) break;
    const ids = await mapLimit(batch, 6, (b) => rehostAvatar(userId, b.source_url));
    const ok = batch.map((b, i) => ({ b, id: ids[i] })).filter((x): x is { b: (typeof batch)[number]; id: string } => Boolean(x.id));
    const failed = batch.filter((_, i) => !ids[i]).map((b) => b.lookup_id);
    await d.tx(async (t) => {
      if (ok.length) {
        await writeLinkedInFieldsBulk(t, userId, ok.map((x) => ({ contactId: x.b.contact_id, lookupId: x.b.lookup_id, fields: { avatar_url: `/api/avatars/${x.id}` } })));
        await rebuildContactProfiles(t, userId, ok.map((x) => x.b.contact_id));
        await t.query("delete from pending_avatars where lookup_id = any($1::uuid[])", [ok.map((x) => x.b.lookup_id)]);
      }
      // Three failed tries (an expired or missing photo) and the person keeps their initials.
      if (failed.length) {
        await t.query("update pending_avatars set attempts = attempts + 1, queued_at = now() where lookup_id = any($1::uuid[])", [failed]);
        await t.query("delete from pending_avatars where lookup_id = any($1::uuid[]) and attempts >= 3", [failed]);
      }
    });
    done += ok.length;
    if (!ok.length) break; // nothing is working right now; try again on a later request
  }
  return done;
}


// ───────────── failures ─────────────

// isVm: the failure happened on the VM (datacenter IP). A rate-limit then parks only the VM for this user
// (vm_stood_down_until) and leaves the account to the Mac; a logout also wipes the stale cookie replica.
async function accountFailure(t: Db, userId: string, reason: JobFailReason, isVm = false) {
  if (reason === "logged_out") {
    await t.query("update linkedin_accounts set status = 'needs_auth', updated_at = now() where user_id = $1", [userId]);
    if (isVm) await t.query("delete from linkedin_sessions where user_id = $1", [userId]); // Mac re-login re-uploads it
  } else if (reason === "rate_limited") {
    if (isVm) {
      await t.query(
        "update linkedin_accounts set vm_stood_down_until = now() + ($2 || ' hours')::interval, updated_at = now() where user_id = $1",
        [userId, String(settings().VM_STANDDOWN_HOURS)],
      );
    } else {
      await t.query(
        `update linkedin_accounts set status = 'rate_limited', consecutive_rate_limits = consecutive_rate_limits + 1,
                paused_until = now() + (least($2::bigint * power(2, consecutive_rate_limits)::bigint, $3::bigint) || ' milliseconds')::interval,
                updated_at = now() where user_id = $1`,
        [userId, settings().RATE_LIMIT_PAUSE_MINUTES * 60_000, settings().RATE_LIMIT_MAX_PAUSE_MINUTES * 60_000],
      );
    }
  }
}

export async function applyFailure(userId: string, deviceId: string, jobId: string, reason: JobFailReason, detail: string, isVm = false) {
  const d = await db();
  await d.tx(async (t) => {
    const job = await leasedJob(t, userId, deviceId, jobId);
    const requeue = () =>
      t.query("update refresh_jobs set status = 'queued', leased_until = null, error = $2, updated_at = now() where id = $1", [job.id, detail]);
    const fail = () =>
      t.query("update refresh_jobs set status = 'failed', error = $2, finished_at = now(), updated_at = now() where id = $1", [job.id, detail]);

    if (reason === "logged_out" || reason === "rate_limited") {
      // The job is fine; the session isn't. Keep it queued so the other side (Mac/VM) can pick it up.
      await requeue();
      await accountFailure(t, userId, reason, isVm);
    } else if (reason === "not_found" || job.attempts >= 3) {
      await fail();
    } else {
      await requeue();
    }
  });
}

// A failed connections page keeps its cursor, so the sync resumes where it stopped.
export async function applyConnectionsFailure(userId: string, reason: JobFailReason, detail: string, isVm = false) {
  const d = await db();
  await d.tx(async (t) => {
    await accountFailure(t, userId, reason, isVm);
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

// ───────────── VM failover: the Mac's cookie replica ─────────────

// The Mac uploads its LinkedIn cookie (encrypted at rest) so the VM runner can authenticate as the user while
// the Mac is offline. The Mac stays the source of truth and refreshes this; it is wiped on logout. No-op unless
// LINKEDIN_COOKIE_KEY is configured (VM cookie storage off).
// `jar` is the full LinkedIn cookie set as a JSON string ({name: value}); the VM sends it verbatim so its requests
// carry the same device cookies the Mac's browser does. li_at/jsessionid are still stored on their own for the
// admin view and for older Mac apps that don't send a jar; the VM prefers the jar when present.
export async function storeLinkedInSession(
  userId: string,
  liAt: string,
  jsessionid: string | null,
  jar: string | null = null,
): Promise<boolean> {
  if (!cookieCryptoConfigured()) return false;
  const d = await db();
  await d.query(
    `insert into linkedin_sessions (user_id, li_at_enc, jsessionid_enc, jar_enc, updated_at) values ($1, $2, $3, $4, now())
       on conflict (user_id) do update set li_at_enc = excluded.li_at_enc, jsessionid_enc = excluded.jsessionid_enc,
         jar_enc = excluded.jar_enc, updated_at = now()`,
    [userId, encryptCookie(liAt), jsessionid ? encryptCookie(jsessionid) : null, jar ? encryptCookie(jar) : null],
  );
  return true;
}

export async function clearLinkedInSession(userId: string) {
  const d = await db();
  await d.query("delete from linkedin_sessions where user_id = $1", [userId]);
}
