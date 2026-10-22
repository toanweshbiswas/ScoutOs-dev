import type { PowerSyncDatabase } from "@powersync/web";
import type { ChangeRow, WorkItem } from "@mesh/core";
import { buildFeed, dueReconnects, navCounts, type FeedItem, type NavCounts, type NewConnectionsDay, type ReconnectDue, type RunStatusInput } from "../feed-model";
import type { ChangeBatch, GroupColor, NoteRow, PersonRef } from "../people-model";
import { dayKey } from "../zone";
import { BATCHES_SQL, json } from "./people";

// The frame, Home, Notes and groups from the Mac app's on-device copy, mirroring the server's loaders (lib/feed.ts
// loadFeed, loadNavCounts, loadRunPanel, loadNotes; lib/crm.ts loadGroups, loadReconnects, loadActivity) and built
// by the same models, so both draw the same screens. Times are ISO text in UTC (compared with julianday();
// substr(…, 1, 10) is the UTC day, as the server's to_char is); booleans arrive as 1/0.

export const bool = (v: unknown) => v === true || v === 1 || v === "1" || v === "true";
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

// What the screens need from the server that the copy doesn't hold.
export interface MacOpts {
  feedDays: number;
  newConnectionDays: number;
  recheck: { everyDays: { close: number; active: number; everyone: number }; activeWindowDays: number };
  defaultCap: number;
  maxCap: number;
  pace: string;
  email: string | null;
  admin: boolean;
  // How LinkedIn shows before an account is linked: "not_linked" when a device has checked in, else "no_device".
  unlinkedState: "not_linked" | "no_device";
  // The LinkedIn account as the server last saw it, shown until the copy has loaded.
  linkedin: { name: string | null; handle: string | null };
}

export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

// ───────────── the feed ─────────────

export async function loadFeedLocal(db: PowerSyncDatabase, o: Pick<MacOpts, "feedDays" | "newConnectionDays">): Promise<FeedItem[]> {
  const [batches, fresh, done] = await Promise.all([
    db.getAll<Record<string, unknown>>(BATCHES_SQL, [`-${o.feedDays} days`]),
    db.getAll<{ connected_at: string; id: string; name: string; avatar_id: string | null }>(
      `select e.connected_at, cl.contact_id as id, coalesce(p.display_name, l.match_key) as name, p.avatar_id
         from social_edges e
         join lookups l on l.id = e.lookup_id
         join contact_lookups cl on cl.lookup_id = e.lookup_id
         left join contact_profiles p on p.id = cl.contact_id
        where e.platform = 'linkedin' and e.is_connection in (1, '1', 'true')
          and julianday(e.connected_at) > julianday('now', ?)
        order by e.connected_at desc`,
      [`-${o.newConnectionDays} days`],
    ),
    db.getAll<{ key: string }>("select key from feed_item_state"),
  ]);
  const changeBatches: ChangeBatch[] = batches.map((b) => ({
    contact_id: String(b.contact_id),
    at: String(b.at),
    name: str(b.name),
    avatar_id: str(b.avatar_id),
    location: str(b.location),
    rows: json<ChangeRow[]>(b.rows) ?? [],
  }));
  const days = new Map<string, NewConnectionsDay>();
  for (const r of fresh) {
    const day = r.connected_at.slice(0, 10);
    const cur = days.get(day) ?? { day, at: r.connected_at, people: [] as PersonRef[] };
    cur.people.push({ id: r.id, name: r.name, avatarId: r.avatar_id });
    days.set(day, cur);
  }
  return buildFeed(changeBatches, [...days.values()], new Set(done.map((d) => d.key)));
}

// ───────────── the frame ─────────────

export interface LocalShell {
  counts: NavCounts;
  feedOpen: number;
  notes: number;
  groups: LocalGroup[];
  prefs: { showNotes: boolean; showFounderWatch: boolean };
  linkedin: { name: string | null; handle: string | null; state: "connected" | "syncing" | "paused" | "signed_out" | "not_linked" | "no_device" };
  activity: { key: string; at: Date; text: string; via: string }[];
}

export interface LocalGroup {
  id: string;
  name: string;
  color: GroupColor;
  cadenceDays: number | null;
  members: number;
}

export async function loadGroupsLocal(db: PowerSyncDatabase): Promise<LocalGroup[]> {
  const rows = await db.getAll<{ id: string; name: string; color: GroupColor; cadence_days: number | null; members: number }>(
    `select g.id, g.name, g.color, g.cadence_days, count(c.id) as members
       from contact_groups g
       left join contact_group_members m on m.group_id = g.id
       left join contacts c on c.id = m.contact_id and c.archived_at is null and c.merged_into_id is null
      group by g.id order by g.created_at`,
  );
  return rows.map((r) => ({ id: r.id, name: r.name, color: r.color, cadenceDays: r.cadence_days === null ? null : Number(r.cadence_days), members: Number(r.members) }));
}

export async function loadShellLocal(db: PowerSyncDatabase, o: MacOpts, feed: FeedItem[]): Promise<LocalShell> {
  const [rows, notes, groups, prefs, acct, imports, merges] = await Promise.all([
    db.getAll<{ id: string; headline: string | null; starred: number; work: string | null }>(
      `select c.id, p.headline, (c.starred_at is not null) as starred,
              case when p.linkedin_fetched_at is not null and not coalesce(p.linkedin_partial, 0) in (1, '1', 'true')
                    and not exists (select 1 from json_each(coalesce(p.work_history, '[]')) e
                                     where json_extract(e.value, '$.end_date') is null
                                       and not (json_extract(e.value, '$.company') like 'career break'
                                         or coalesce(json_extract(e.value, '$.role'), '') like '%sabbatical%'
                                         or coalesce(json_extract(e.value, '$.role'), '') like '%career break%'
                                         or coalesce(json_extract(e.value, '$.role'), '') like '%laid off%'))
                   then p.work_history end as work
         from contacts c left join contact_profiles p on p.id = c.id
        where c.archived_at is null and c.merged_into_id is null`,
    ),
    db.get<{ n: number }>("select count(*) as n from contact_notes"),
    loadGroupsLocal(db),
    db.getOptional<{ show_notes: unknown; show_founder_watch: unknown }>("select show_notes, show_founder_watch from user_prefs"),
    loadAccount(db),
    db.getAll<{ day: string; at: string; n: number; one_name: string | null }>(
      `select substr(c.created_at, 1, 10) as day, max(c.created_at) as at, count(*) as n, min(p.display_name) as one_name
         from contacts c left join contact_profiles p on p.id = c.id
        where julianday(c.created_at) > julianday('now', '-30 days') and c.merged_into_id is null
        group by 1 order by 1 desc limit 8`,
    ),
    db.getAll<{ day: string; at: string; n: number }>(
      `select substr(updated_at, 1, 10) as day, max(updated_at) as at, count(*) as n
         from contacts where merged_into_id is not null and julianday(updated_at) > julianday('now', '-30 days')
        group by 1 order by 1 desc limit 4`,
    ),
  ]);
  const slug = str(acct?.bound_slug);
  return {
    counts: navCounts(
      rows.map((r) => ({ id: r.id, headline: r.headline, starred: bool(r.starred), work: json<WorkItem[]>(r.work) })),
      feed,
    ),
    feedOpen: feed.filter((i) => !i.done).length,
    notes: Number(notes.n),
    groups,
    prefs: { showNotes: prefs ? bool(prefs.show_notes) : true, showFounderWatch: prefs ? bool(prefs.show_founder_watch) : true },
    linkedin: {
      name: str(acct?.bound_name),
      handle: slug,
      state: !slug
        ? o.unlinkedState
        : acct!.status === "needs_auth"
          ? "signed_out"
          : bool(acct!.user_paused) || pausedUntil(acct)
            ? "paused"
            : acct!.connections_sync_started_at || bool(acct!.connections_sync_requested)
              ? "syncing"
              : "connected",
    },
    activity: [
      ...imports.map((r) => ({
        key: `i${r.day}`,
        at: new Date(r.at),
        text: Number(r.n) === 1 ? `${r.one_name ?? "Someone"} was imported` : `${Number(r.n).toLocaleString()} people imported`,
        via: "via LinkedIn",
      })),
      ...merges.map((r) => ({ key: `m${r.day}`, at: new Date(r.at), text: Number(r.n) === 1 ? "1 duplicate merged" : `${r.n} duplicates merged`, via: "Duplicates" })),
    ].sort((a, b) => b.at.getTime() - a.at.getTime()),
  };
}

// ───────────── the run ─────────────

type Account = Record<string, unknown> & {
  status: string;
  bound_name: string | null;
  bound_slug: string | null;
  paused_until: string | null;
};

const loadAccount = (db: PowerSyncDatabase) =>
  db.getOptional<Account>(
    `select status, user_paused, paused_until, profiles_fetched_today, daily_cap, cap_day, connections_total, connections_fetched,
            connections_sync_started_at, connections_sync_requested, bound_name, bound_slug
       from linkedin_accounts`,
  );

const pausedUntil = (a: Account | null) => (a?.paused_until && new Date(a.paused_until).getTime() > Date.now() ? new Date(a.paused_until) : null);

export async function loadRunLocal(db: PowerSyncDatabase, o: Pick<MacOpts, "defaultCap" | "maxCap" | "pace">): Promise<RunStatusInput> {
  const [acct, queued] = await Promise.all([
    loadAccount(db),
    db.get<{ n: number }>("select count(*) as n from refresh_jobs where status in ('queued', 'leased')"),
  ]);
  const tz = timeZone();
  const cap = Math.max(1, Math.min(o.maxCap, Math.round(Number(acct?.daily_cap ?? o.defaultCap))));
  return {
    status: acct?.status ?? "disconnected",
    userPaused: bool(acct?.user_paused),
    pausedUntil: pausedUntil(acct),
    fetchedToday: acct && str(acct.cap_day)?.slice(0, 10) === dayKey(tz) ? Number(acct.profiles_fetched_today ?? 0) : 0,
    dailyCap: cap,
    queued: Number(queued.n),
    connectionsTotal: acct?.connections_total == null ? null : Number(acct.connections_total),
    connectionsSynced: Number(acct?.connections_fetched ?? 0),
    syncing: Boolean(acct?.connections_sync_started_at) || bool(acct?.connections_sync_requested),
    pace: o.pace,
    timeZone: tz,
  };
}

// ───────────── reconnects, notes, a group's members ─────────────

export async function loadReconnectsLocal(db: PowerSyncDatabase): Promise<{ due: ReconnectDue[]; doneKeys: Set<string> }> {
  const [rows, done] = await Promise.all([
    db.getAll<{ id: string; name: string | null; avatar_id: string | null; every_days: number; last_touch: string }>(
      `select c.id, p.display_name as name, p.avatar_id,
              coalesce(min(rc.every_days, gm.days), rc.every_days, gm.days) as every_days,
              max(coalesce(n.last_note, ''), coalesce(r.last_done, ''), coalesce(c.last_reconnected_at, ''), coalesce(rc.created_at, ''), coalesce(gm.added, '')) as last_touch
         from contacts c
         left join contact_profiles p on p.id = c.id
         left join reconnect_cadences rc on rc.id = c.id
         left join (select m.contact_id, min(g.cadence_days) as days, min(m.added_at) as added
                      from contact_group_members m join contact_groups g on g.id = m.group_id
                     where g.cadence_days is not null group by m.contact_id) gm on gm.contact_id = c.id
         left join (select contact_id, max(created_at) as last_note from contact_notes group by contact_id) n on n.contact_id = c.id
         left join (select contact_id, max(done_at) as last_done from reminders where done_at is not null group by contact_id) r on r.contact_id = c.id
        where c.archived_at is null and c.merged_into_id is null
          and (rc.every_days is not null or gm.days is not null)`,
    ),
    db.getAll<{ key: string }>("select key from feed_item_state where key like 'r:%'"),
  ]);
  return { due: dueReconnects(rows.map((r) => ({ ...r, every_days: Number(r.every_days) }))), doneKeys: new Set(done.map((d) => d.key)) };
}

export async function loadNotesLocal(db: PowerSyncDatabase): Promise<NoteRow[]> {
  const rows = await db.getAll<{ id: string; body: string; created_at: string; contact_id: string; name: string | null; avatar_id: string | null }>(
    `select n.id, n.body, n.created_at, n.contact_id, p.display_name as name, p.avatar_id
       from contact_notes n left join contact_profiles p on p.id = n.contact_id
      order by n.created_at desc limit 300`,
  );
  return rows.map((r) => ({ id: r.id, body: r.body, createdAt: new Date(r.created_at), person: { id: r.contact_id, name: r.name ?? "Unnamed", avatarId: r.avatar_id } }));
}

export async function loadGroupMembersLocal(db: PowerSyncDatabase, groupId: string): Promise<Set<string>> {
  const rows = await db.getAll<{ contact_id: string }>("select contact_id from contact_group_members where group_id = ?", [groupId]);
  return new Set(rows.map((r) => r.contact_id));
}

// Tables whose changes can change these screens.
export const SHELL_TABLES = [
  "contacts",
  "contact_profiles",
  "contact_notes",
  "contact_groups",
  "contact_group_members",
  "user_prefs",
  "linkedin_accounts",
  "enrichment_changelog",
  "social_edges",
  "contact_lookups",
  "lookups",
  "feed_item_state",
];
export const HOME_TABLES = [...SHELL_TABLES, "reconnect_cadences", "reminders", "refresh_jobs"];
