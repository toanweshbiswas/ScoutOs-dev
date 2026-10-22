import {
  classifyChanges,
  isFounderSignal,
  looksLikeFounder,
  type ChangeRow,
  type EducationItem,
  type Signal,
  type SignalType,
  type WorkItem,
} from "@mesh/core";
import { cache } from "react";
import { memo } from "./memo";
import { db, one } from "./db";
import { nextRecheck, type RecheckTier } from "./recheck";
import { clampDailyCap, paceLabel, settings } from "./settings";
import { voyagerConfig } from "./linkedin";
import { dayKey, startOfDay as zoneDayStart, storedTimeZone, userTimeZone } from "./time";
import { strengthOf, type Strength } from "./crm";

// Read models for the SapienOs UI: the Home feed, People, Search, a person's page and the
// run panel. Everything is derived from what the sync already records; nothing here calls LinkedIn.

export type FeedFilter = "all" | SignalType | "new" | "founder";
export const FEED_FILTERS: FeedFilter[] = ["all", "headline", "job", "left", "promo", "new", "founder"];

export interface PersonRef {
  id: string;
  name: string;
  avatarId: string | null;
}

export type FeedItem =
  | { key: string; kind: "signal"; at: Date; done: boolean; person: PersonRef & { location: string | null }; signal: Signal; founder: boolean }
  | { key: string; kind: "new"; at: Date; done: boolean; people: PersonRef[] };


interface Batch {
  contact_id: string;
  at: Date;
  name: string | null;
  avatar_id: string | null;
  location: string | null;
  rows: ChangeRow[];
}

// Cached per request: the nav, the page and the run panel all read the same feed.
export const loadFeed = cache((userId: string): Promise<FeedItem[]> => memo(`feed:${userId}`, () => loadFeedUncached(userId)));

async function loadFeedUncached(userId: string): Promise<FeedItem[]> {
  const d = await db();
  // One refresh of one person writes all its changes in the same minute: that's one feed card.
  const batches = await d.query<Batch>(
    `select c.contact_id, max(c.created_at) as at, p.display_name as name, p.avatar_id, p.location,
            json_agg(json_build_object('field_name', c.field_name, 'kind', c.kind, 'old_value', c.old_value, 'new_value', c.new_value)) as rows
       from enrichment_changelog c
       join contacts k on k.id = c.contact_id and k.archived_at is null and k.merged_into_id is null
       left join contact_profiles p on p.contact_id = c.contact_id
      where c.user_id = $1 and c.created_at > now() - ($2 || ' days')::interval
      group by c.contact_id, date_trunc('minute', c.created_at), p.display_name, p.avatar_id, p.location`,
    [userId, String(settings().FEED_DAYS)],
  );
  const fresh = await d.query<{ day: string; at: Date; people: PersonRef[] }>(
    `select to_char(e.connected_at, 'YYYY-MM-DD') as day, max(e.connected_at) as at,
            json_agg(json_build_object('id', cl.contact_id, 'name', coalesce(p.display_name, l.match_key), 'avatarId', p.avatar_id)
                     order by e.connected_at desc) as people
       from social_edges e
       join lookups l on l.id = e.lookup_id
       join contact_lookups cl on cl.lookup_id = e.lookup_id
       left join contact_profiles p on p.contact_id = cl.contact_id
      where e.user_id = $1 and e.platform = 'linkedin' and e.is_connection
        and e.connected_at > now() - ($2 || ' days')::interval
      group by 1`,
    [userId, String(settings().NEW_CONNECTION_DAYS)],
  );
  const doneKeys = new Set(
    (await d.query<{ key: string }>("select key from feed_item_state where user_id = $1", [userId])).map((r) => r.key),
  );

  const items: FeedItem[] = [];
  for (const b of batches) {
    const signal = classifyChanges(b.rows);
    if (!signal) continue;
    const key = `c:${b.contact_id}:${new Date(b.at).toISOString().slice(0, 16)}`;
    items.push({
      key,
      kind: "signal",
      at: new Date(b.at),
      done: doneKeys.has(key),
      person: { id: b.contact_id, name: b.name ?? "Unnamed", avatarId: b.avatar_id, location: b.location },
      signal,
      founder: isFounderSignal(signal),
    });
  }
  for (const f of fresh) {
    const key = `n:${f.day}`;
    items.push({ key, kind: "new", at: new Date(f.at), done: doneKeys.has(key), people: f.people });
  }
  return items.sort((a, b) => b.at.getTime() - a.at.getTime());
}

export function filterFeed(items: FeedItem[], f: FeedFilter): FeedItem[] {
  if (f === "all") return items;
  if (f === "new") return items.filter((i) => i.kind === "new");
  if (f === "founder") return items.filter((i) => i.kind === "signal" && i.founder);
  return items.filter((i) => i.kind === "signal" && i.signal.type === f);
}

export function feedCounts(items: FeedItem[]): Record<FeedFilter, number> {
  return Object.fromEntries(FEED_FILTERS.map((f) => [f, filterFeed(items, f).length])) as Record<FeedFilter, number>;
}

// ───────────── people & search ─────────────

export interface PersonRow extends PersonRef {
  headline: string | null;
  location: string | null;
  starred: boolean;
  founder: boolean;
  lastSignalAt: Date | null;
  fetched: boolean;
  hasNotes: boolean;
  signalTypes: SignalType[];
  skills: string[];
  strength: Strength;
  createdAt: Date;
  hay: string;
}

export type PeopleTab = "all" | "founder" | "starred";

export const loadPeople = cache((userId: string): Promise<PersonRow[]> => memo(`people:${userId}`, () => loadPeopleUncached(userId)));

// Just the sidebar's numbers (people, starred, founder watch), without the full list: the list carries every
// contact's work history and skills (megabytes), which every page used to load only to count it.
export interface NavCounts {
  people: number;
  starred: number;
  founders: number;
}
export const loadNavCounts = cache((userId: string): Promise<NavCounts> =>
  memo(`nav:${userId}`, async () => {
    const d = await db();
    const [rows, feed] = await Promise.all([
      d.query<{ id: string; headline: string | null; starred: boolean }>(
        `select c.id, p.headline, c.starred_at is not null as starred
           from contacts c left join contact_profiles p on p.contact_id = c.id
          where c.user_id = $1 and c.archived_at is null and c.merged_into_id is null`,
        [userId],
      ),
      loadFeed(userId),
    ]);
    // Same rule as the people list: a founder signal in the feed, or a headline that says so.
    const founderSignal = new Set(feed.filter((i) => i.kind === "signal" && i.founder).map((i) => (i.kind === "signal" ? i.person.id : "")));
    return {
      people: rows.length,
      starred: rows.filter((r) => r.starred).length,
      founders: rows.filter((r) => founderSignal.has(r.id) || looksLikeFounder(r.headline)).length,
    };
  }),
);

async function loadPeopleUncached(userId: string): Promise<PersonRow[]> {
  const d = await db();
  const [rows, feed] = await Promise.all([
    d.query<{
      id: string;
      name: string | null;
      slug: string | null;
      headline: string | null;
      location: string | null;
      avatar_id: string | null;
      starred: boolean;
      fetched: boolean;
      has_notes: boolean;
      work: WorkItem[] | null;
      skills: string[] | null;
      recent_notes: number;
      keep: boolean;
      cadence_group: boolean;
      reminder: boolean;
      created_at: Date;
    }>(
      `select c.id, p.display_name as name, p.headline, p.location, p.avatar_id, c.starred_at is not null as starred,
              p.linkedin_fetched_at is not null as fetched, p.work_history as work, c.created_at,
              (nn.contact_id is not null) as has_notes, coalesce(nn.recent, 0)::int as recent_notes, li.match_key as slug, sk.value as skills,
              (rc.contact_id is not null) as keep, (cg.contact_id is not null) as cadence_group, (rm.contact_id is not null) as reminder
         from contacts c
         left join contact_profiles p on p.contact_id = c.id
         left join (select contact_id, count(*) filter (where created_at > now() - interval '180 days') as recent
                      from contact_notes where user_id = $1 group by contact_id) nn on nn.contact_id = c.id
         left join reconnect_cadences rc on rc.contact_id = c.id
         left join (select distinct m.contact_id from contact_group_members m join contact_groups g on g.id = m.group_id
                     where m.user_id = $1 and g.cadence_days is not null) cg on cg.contact_id = c.id
         left join (select distinct contact_id from reminders where user_id = $1 and done_at is null) rm on rm.contact_id = c.id
         left join (select distinct on (cl.contact_id) cl.contact_id, e.value
                      from contact_lookups cl join lookup_enrichment e on e.lookup_id = cl.lookup_id and e.field_name = 'skills'
                     where cl.user_id = $1 order by cl.contact_id, e.fetched_at desc) sk on sk.contact_id = c.id
         left join (select distinct on (cl.contact_id) cl.contact_id, l.match_key
                      from contact_lookups cl join lookups l on l.id = cl.lookup_id and l.type = 'linkedin'
                     where cl.user_id = $1 order by cl.contact_id, cl.is_primary desc) li on li.contact_id = c.id
        where c.user_id = $1 and c.archived_at is null and c.merged_into_id is null`,
      [userId],
    ),
    loadFeed(userId),
  ]);
  const bySignal = new Map<string, { at: Date; founder: boolean; types: SignalType[] }>();
  for (const i of feed) {
    if (i.kind !== "signal") continue;
    const cur = bySignal.get(i.person.id);
    bySignal.set(i.person.id, {
      at: cur && cur.at > i.at ? cur.at : i.at,
      founder: Boolean(cur?.founder) || i.founder,
      types: [...(cur?.types ?? []), i.signal.type],
    });
  }
  return rows
    .map((r) => {
      const s = bySignal.get(r.id);
      const name = r.name ?? r.slug ?? "Unnamed";
      const work = (r.work ?? []).map((w) => `${w.role ?? ""} ${w.company}`).join(" ");
      const skills = r.skills ?? [];
      return {
        id: r.id,
        name,
        avatarId: r.avatar_id,
        headline: r.headline,
        location: r.location,
        starred: r.starred,
        founder: Boolean(s?.founder) || looksLikeFounder(r.headline),
        lastSignalAt: s?.at ?? null,
        fetched: r.fetched,
        hasNotes: r.has_notes,
        signalTypes: s?.types ?? [],
        skills,
        strength: strengthOf({ starred: r.starred, recentNotes: r.recent_notes, keep: r.keep, cadenceGroup: r.cadence_group, reminder: r.reminder }),
        createdAt: new Date(r.created_at),
        hay: `${name} ${r.headline ?? ""} ${work} ${r.location ?? ""} ${skills.join(" ")}`.toLowerCase(),
      };
    })
    .sort((a, b) => lastName(a.name).localeCompare(lastName(b.name)) || a.name.localeCompare(b.name));
}

// The last word with a letter in it: "Riya Kapoor ." sorts under K, not under ".".
export const lastName = (n: string) => n.trim().split(/\s+/).filter((w) => /\p{L}/u.test(w)).at(-1) ?? n;

export function peopleTab(rows: PersonRow[], tab: PeopleTab) {
  if (tab === "founder") return rows.filter((r) => r.founder);
  if (tab === "starred") return rows.filter((r) => r.starred);
  return rows;
}

// Same query language as the design's search tips: plain words, [a b] for either, -word to exclude,
// and keywords founder / left / headline / notes / starred.
export function searchPeople(rows: PersonRow[], q: string): PersonRow[] {
  const tokens = q.toLowerCase().match(/\[[^\]]*\]|-?"[^"]*"|\S+/g) ?? [];
  if (!tokens.length) return [];
  return rows.filter((p) =>
    tokens.every((t) => {
      if (t.startsWith("[")) return t.slice(1, -1).split(/\s+/).filter(Boolean).some((o) => p.hay.includes(o));
      const neg = t.startsWith("-");
      const w = (neg ? t.slice(1) : t).replace(/"/g, "");
      if (!w) return true;
      const hit =
        w === "founder" ? p.founder
        : w === "left" ? p.signalTypes.includes("left")
        : w === "headline" ? p.signalTypes.includes("headline")
        : w === "notes" ? p.hasNotes
        : w === "starred" ? p.starred
        : p.hay.includes(w);
      return neg ? !hit : hit;
    }),
  );
}

// ───────────── one person ─────────────

export interface PersonPage {
  id: string;
  name: string;
  avatarId: string | null;
  headline: string | null;
  location: string | null;
  bio: string | null;
  work: WorkItem[];
  education: EducationItem[];
  linkedinUrl: string | null;
  connectedAt: Date | null;
  createdAt: Date;
  starred: boolean;
  keepEveryDays: number | null;
  reminder: { id: string; dueAt: Date } | null;
  notes: { id: string; body: string; createdAt: Date }[];
  signals: Extract<FeedItem, { kind: "signal" }>[];
  fieldSources: Record<string, string>;
  fetchedAt: Date | null;
  partial: boolean;
  job: { status: string; error: string | null } | null;
  recheck: { tier: RecheckTier; dueAt: Date } | null;
  skills: string[];
  strength: Strength;
  groups: { id: string; name: string; color: string }[];
  related: PersonRef[];
  archived: boolean;
  mergedInto: string | null;
}

export async function loadPerson(userId: string, id: string): Promise<PersonPage | null> {
  const d = await db();
  const c = await one<{
    id: string;
    created_at: Date;
    starred: boolean;
    name: string | null;
    headline: string | null;
    location: string | null;
    bio: string | null;
    avatar_id: string | null;
    work: WorkItem[] | null;
    education: EducationItem[] | null;
    field_sources: Record<string, string> | null;
    fetched_at: Date | null;
    partial: boolean | null;
    archived: boolean;
    merged_into: string | null;
  }>(
    d,
    `select c.id, c.created_at, c.archived_at is not null as archived, c.merged_into_id as merged_into, c.starred_at is not null as starred, p.display_name as name, p.headline, p.location, p.bio,
            p.avatar_id, p.work_history as work, p.education, p.field_sources, p.linkedin_fetched_at as fetched_at,
            p.linkedin_partial as partial
       from contacts c left join contact_profiles p on p.contact_id = c.id
      where c.id = $1 and c.user_id = $2`,
    [id, userId],
  );
  if (!c) return null;
  const [li, notes, reminder, keep, job, feed, recheck, skills, groups, related] = await Promise.all([
    one<{ value: string; match_key: string; connected_at: Date | null }>(
      d,
      `select l.value, l.match_key, e.connected_at from contact_lookups cl join lookups l on l.id = cl.lookup_id
         left join social_edges e on e.lookup_id = l.id and e.platform = 'linkedin'
        where cl.contact_id = $1 and l.type = 'linkedin' order by cl.is_primary desc limit 1`,
      [id],
    ),
    d.query<{ id: string; body: string; created_at: Date }>(
      "select id, body, created_at from contact_notes where contact_id = $1 and user_id = $2 order by created_at desc",
      [id, userId],
    ),
    one<{ id: string; due_at: Date }>(d, "select id, due_at from reminders where contact_id = $1 and user_id = $2 and done_at is null", [id, userId]),
    one<{ every_days: number }>(d, "select every_days from reconnect_cadences where contact_id = $1 and user_id = $2", [id, userId]),
    one<{ status: string; error: string | null }>(
      d,
      "select status, error from refresh_jobs where contact_id = $1 order by created_at desc limit 1",
      [id],
    ),
    loadFeed(userId),
    nextRecheck(d, userId, id),
    one<{ value: string[] }>(
      d,
      `select e.value from contact_lookups cl join lookup_enrichment e on e.lookup_id = cl.lookup_id and e.field_name = 'skills'
        where cl.contact_id = $1 order by e.fetched_at desc limit 1`,
      [id],
    ),
    d.query<{ id: string; name: string; color: string; cadence_days: number | null }>(
      `select g.id, g.name, g.color, g.cadence_days from contact_group_members m join contact_groups g on g.id = m.group_id
        where m.contact_id = $1 and m.user_id = $2 order by g.created_at`,
      [id, userId],
    ),
    d.query<PersonRef>(
      `select c.id, coalesce(p.display_name, 'Unnamed') as name, p.avatar_id as "avatarId"
         from contact_relations r
         join contacts c on c.id = case when r.a_id = $1 then r.b_id else r.a_id end
         left join contact_profiles p on p.contact_id = c.id
        where r.user_id = $2 and (r.a_id = $1 or r.b_id = $1) and c.archived_at is null and c.merged_into_id is null
        order by r.created_at`,
      [id, userId],
    ),
  ]);
  const notesRecent = notes.filter((n) => Date.now() - new Date(n.created_at).getTime() < 180 * 86_400_000).length;
  return {
    id: c.id,
    name: c.name ?? li?.match_key ?? "Unnamed",
    avatarId: c.avatar_id,
    headline: c.headline,
    location: c.location,
    bio: c.bio,
    work: c.work ?? [],
    education: c.education ?? [],
    linkedinUrl: li?.value ?? null,
    connectedAt: li?.connected_at ?? null,
    createdAt: c.created_at,
    starred: c.starred,
    keepEveryDays: keep?.every_days ?? null,
    reminder: reminder ? { id: reminder.id, dueAt: reminder.due_at } : null,
    notes: notes.map((n) => ({ id: n.id, body: n.body, createdAt: n.created_at })),
    signals: feed.filter((i): i is Extract<FeedItem, { kind: "signal" }> => i.kind === "signal" && i.person.id === id),
    fieldSources: c.field_sources ?? {},
    fetchedAt: c.fetched_at,
    partial: Boolean(c.partial),
    job: job ?? null,
    recheck,
    skills: skills?.value ?? [],
    strength: strengthOf({
      starred: c.starred,
      recentNotes: notesRecent,
      keep: Boolean(keep),
      cadenceGroup: groups.some((g) => g.cadence_days !== null),
      reminder: Boolean(reminder),
    }),
    groups: groups.map((g) => ({ id: g.id, name: g.name, color: g.color })),
    related,
    archived: c.archived,
    mergedInto: c.merged_into,
  };
}

// ───────────── run panel ─────────────

export interface RunPanel {
  status: string;
  userPaused: boolean;
  pausedUntil: Date | null;
  fetchedToday: number;
  dailyCap: number;
  queued: number;
  fetchTimesToday: Date[];
  connectionsTotal: number | null;
  connectionsSynced: number;
  lastConnectionsSync: Date | null;
  syncing: boolean;
  changesToday: number;
  founders: Extract<FeedItem, { kind: "signal" }>[];
  byType: { type: SignalType | "new"; count: number }[];
  autoRefresh: boolean;
  contacts: number;
  pace: string;
  maxDailyCap: number;
  // Everyone's full profile, overall: how many are fetched, out of how many, and when it should be done.
  profilesDone: number;
  profilesTotal: number;
  eta: { days: number; finishOn: Date; minutesPerDay: number } | null;
  // The user's time zone: "today", the daily reset and every time shown on the panel use it.
  timeZone: string;
  linkedin: ConnectedAccount;
}

// One connected social account: which app, which account on it, through which device, and its state.
export interface ConnectedAccount {
  app: "linkedin";
  name: string | null;
  handle: string | null;
  profileUrl: string | null;
  linkedAt: Date | null;
  state: "connected" | "syncing" | "paused" | "signed_out" | "not_linked" | "no_device";
  devices: { label: string; signedInAs: string | null; matches: boolean; lastSeen: Date | null }[];
}

// Saves the browser's time zone first (when there's a browser), so the very first view is already in it.
export const loadRunPanel = cache(async (userId: string): Promise<RunPanel> => {
  const tz = await userTimeZone(userId).catch(() => "");
  return memo(`run:${userId}:${tz}`, () => loadRunPanelUncached(userId));
});

async function loadRunPanelUncached(userId: string): Promise<RunPanel> {
  const d = await db();
  const timeZone = await storedTimeZone(d, userId);
  const today = dayKey(timeZone);
  const dayStart = zoneDayStart(timeZone);
  const [acct, queued, times, contacts, feed, devices, done] = await Promise.all([
    one<{
      status: string;
      user_paused: boolean;
      paused_until: Date | null;
      profiles_fetched_today: number;
      daily_cap: number;
      cap_day: string | null;
      connections_total: number | null;
      connections_fetched: number;
      last_connections_sync_at: Date | null;
      connections_sync_started_at: Date | null;
      connections_sync_requested: boolean;
      auto_refresh_profiles: boolean;
      bound_name: string | null;
      bound_slug: string | null;
      bound_at: Date | null;
    }>(
      d,
      `select status, user_paused, paused_until, profiles_fetched_today, daily_cap, to_char(cap_day, 'YYYY-MM-DD') as cap_day,
              connections_total, connections_fetched, last_connections_sync_at, connections_sync_started_at,
              connections_sync_requested, auto_refresh_profiles, bound_name, bound_slug, bound_at
         from linkedin_accounts where user_id = $1`,
      [userId],
    ),
    one<{ n: number }>(d, "select count(*)::int as n from refresh_jobs where user_id = $1 and status in ('queued','leased')", [userId]),
    d.query<{ finished_at: Date }>(
      "select finished_at from refresh_jobs where user_id = $1 and status = 'done' and finished_at >= $2 order by finished_at",
      [userId, dayStart],
    ),
    one<{ n: number }>(d, "select count(*)::int as n from contacts where user_id = $1 and archived_at is null", [userId]),
    loadFeed(userId),
    d.query<{ label: string | null; linkedin_slug: string | null; linkedin_name: string | null; last_seen_at: Date | null }>(
      `select label, linkedin_slug, linkedin_name, last_seen_at from extension_devices
        where user_id = $1 and revoked_at is null and last_seen_at > now() - interval '7 days'
        order by last_seen_at desc limit 5`,
      [userId],
    ),
    one<{ n: number }>(
      d,
      `select count(*)::int as n from contact_profiles p join contacts c on c.id = p.contact_id
        where p.user_id = $1 and p.linkedin_fetched_at is not null and c.archived_at is null and c.merged_into_id is null`,
      [userId],
    ),
  ]);
  const cap = clampDailyCap(acct?.daily_cap ?? settings().LINKEDIN_DEFAULT_DAILY_CAP);
  const usedToday = acct?.cap_day === today ? acct.profiles_fetched_today : 0;
  const profilesDone = done?.n ?? 0;
  // Connections not imported yet still need a full profile each, so they count toward the total.
  const profilesTotal = Math.max(contacts?.n ?? 0, acct?.connections_total ?? 0, profilesDone);
  const remaining = profilesTotal - profilesDone;
  const { spacingMs, jitterMs } = voyagerConfig();
  const perProfileMin = (spacingMs + jitterMs / 2) / 60_000;
  let eta: RunPanel["eta"] = null;
  if (remaining > 0) {
    const leftToday = Math.max(0, cap - usedToday);
    // Limits reset at midnight in the user's zone: whatever doesn't fit today takes one more day per `cap` profiles.
    const days = remaining <= leftToday ? 0 : Math.ceil((remaining - leftToday) / cap);
    const finish = new Date();
    if (days > 0) {
      const lastDay = zoneDayStart(timeZone, new Date(dayStart.getTime() + (days + 0.5) * 86_400_000));
      const onLastDay = remaining - leftToday - (days - 1) * cap;
      finish.setTime(lastDay.getTime() + onLastDay * perProfileMin * 60_000);
    } else finish.setTime(finish.getTime() + remaining * perProfileMin * 60_000);
    eta = { days, finishOn: finish, minutesPerDay: Math.round(cap * perProfileMin) };
  }
  const weekAgo = Date.now() - 7 * 86_400_000;
  const week = feed.filter((i) => i.at.getTime() > weekAgo);
  const types: (SignalType | "new")[] = ["headline", "job", "left", "promo", "new"];
  return {
    status: acct?.status ?? "disconnected",
    userPaused: acct?.user_paused ?? false,
    pausedUntil: acct?.paused_until && acct.paused_until.getTime() > Date.now() ? acct.paused_until : null,
    fetchedToday: acct?.cap_day === today ? acct.profiles_fetched_today : 0,
    dailyCap: cap,
    queued: queued?.n ?? 0,
    fetchTimesToday: times.map((t) => t.finished_at),
    connectionsTotal: acct?.connections_total ?? null,
    connectionsSynced: acct?.connections_fetched ?? 0,
    lastConnectionsSync: acct?.last_connections_sync_at ?? null,
    syncing: Boolean(acct?.connections_sync_started_at || acct?.connections_sync_requested),
    changesToday: feed.filter((i) => i.at >= dayStart).length,
    founders: feed.filter((i): i is Extract<FeedItem, { kind: "signal" }> => i.kind === "signal" && i.founder).slice(0, 6),
    byType: types.map((type) => ({
      type,
      count: week.filter((i) => (type === "new" ? i.kind === "new" : i.kind === "signal" && i.signal.type === type)).length,
    })),
    autoRefresh: acct?.auto_refresh_profiles ?? true,
    contacts: contacts?.n ?? 0,
    pace: paceLabel(voyagerConfig().spacingMs, voyagerConfig().jitterMs),
    maxDailyCap: settings().LINKEDIN_MAX_DAILY_CAP,
    profilesDone,
    profilesTotal,
    eta,
    timeZone,
    linkedin: {
      app: "linkedin",
      name: acct?.bound_name ?? null,
      handle: acct?.bound_slug ?? null,
      profileUrl: acct?.bound_slug ? `https://www.linkedin.com/in/${encodeURIComponent(acct.bound_slug)}/` : null,
      linkedAt: acct?.bound_at ?? null,
      state: !acct?.bound_slug
        ? devices.length
          ? "not_linked"
          : "no_device"
        : acct.status === "needs_auth"
          ? "signed_out"
          : acct.user_paused || (acct.paused_until && acct.paused_until.getTime() > Date.now())
            ? "paused"
            : acct.connections_sync_started_at || acct.connections_sync_requested
              ? "syncing"
              : "connected",
      devices: devices.map((v) => ({
        label: v.label ?? "Device",
        signedInAs: v.linkedin_slug ? `${v.linkedin_name ?? v.linkedin_slug} (@${v.linkedin_slug})` : null,
        matches: Boolean(v.linkedin_slug) && v.linkedin_slug === acct?.bound_slug,
        lastSeen: v.last_seen_at,
      })),
    },
  };
}

// ───────────── notes ─────────────

export interface NoteRow {
  id: string;
  body: string;
  createdAt: Date;
  person: PersonRef;
}

export async function loadNotes(userId: string): Promise<NoteRow[]> {
  const d = await db();
  const rows = await d.query<{ id: string; body: string; created_at: Date; contact_id: string; name: string | null; avatar_id: string | null }>(
    `select n.id, n.body, n.created_at, n.contact_id, p.display_name as name, p.avatar_id
       from contact_notes n left join contact_profiles p on p.contact_id = n.contact_id
      where n.user_id = $1 order by n.created_at desc limit 300`,
    [userId],
  );
  return rows.map((r) => ({ id: r.id, body: r.body, createdAt: r.created_at, person: { id: r.contact_id, name: r.name ?? "Unnamed", avatarId: r.avatar_id } }));
}
