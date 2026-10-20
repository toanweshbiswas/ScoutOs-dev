import { cache } from "react";
import { db, one, type Db } from "./db";
import { HttpError } from "./http";
import { memo } from "./memo";
import { rebuildContactProfile } from "./profiles";
import type { PersonRef, PersonRow } from "./feed";

// Groups, related people, network strength, reconnect suggestions, duplicates, archive and preferences.
// Everything here is the user's own data; nothing calls LinkedIn.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const checkId = (id: string) => {
  if (!UUID.test(id)) throw new HttpError(400, "bad_id");
  return id;
};

async function ownContacts(d: Db, userId: string, ids: string[]) {
  const rows = await d.query<{ id: string }>("select id from contacts where user_id = $1 and id = any($2::uuid[])", [userId, ids.map(checkId)]);
  if (rows.length !== new Set(ids).size) throw new HttpError(404, "Someone in that list no longer exists.");
}

// ───────────── groups ─────────────

export const GROUP_COLORS = {
  amber: "#f5b84a", orange: "#f08a3e", red: "#e5534b", pink: "#e0618f", lilac: "#b9a2d8", periwinkle: "#8a9bd6",
  sky: "#4a9fd4", blue: "#1f7fc4", slate: "#7b9fb0", teal: "#3fb2b5", green: "#6cbb55", emerald: "#2f9d62",
  grey: "#9a9a9a", graphite: "#6b6b6b", charcoal: "#474747",
} as const;
export type GroupColor = keyof typeof GROUP_COLORS;

// Reconnect rhythms offered for a group or a person, in days; null turns it off.
export const CADENCES: { days: number | null; label: string; short: string }[] = [
  { days: 7, label: "Every week", short: "Wk" },
  { days: 30, label: "Every month", short: "Mo" },
  { days: 90, label: "Every quarter", short: "Qr" },
  { days: 365, label: "Every year", short: "Yr" },
  { days: null, label: "No reminders", short: "Off" },
];

export interface Group {
  id: string;
  name: string;
  color: GroupColor;
  cadenceDays: number | null;
  members: number;
}

export const loadGroups = cache((userId: string): Promise<Group[]> => memo(`groups:${userId}`, async () => {
  const d = await db();
  const rows = await d.query<{ id: string; name: string; color: GroupColor; cadence_days: number | null; members: number }>(
    `select g.id, g.name, g.color, g.cadence_days, count(c.id)::int as members
       from contact_groups g
       left join contact_group_members m on m.group_id = g.id
       left join contacts c on c.id = m.contact_id and c.archived_at is null and c.merged_into_id is null
      where g.user_id = $1 group by g.id order by g.created_at`,
    [userId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, color: r.color, cadenceDays: r.cadence_days, members: r.members }));
}));

export async function groupMemberIds(userId: string, groupId: string): Promise<Set<string>> {
  const d = await db();
  const rows = await d.query<{ contact_id: string }>(
    "select contact_id from contact_group_members where group_id = $1 and user_id = $2",
    [checkId(groupId), userId],
  );
  return new Set(rows.map((r) => r.contact_id));
}

export async function createGroup(userId: string, name = "New Group"): Promise<string> {
  const d = await db();
  const r = await one<{ id: string }>(d, "insert into contact_groups (user_id, name) values ($1, $2) returning id", [userId, name.trim().slice(0, 80) || "New Group"]);
  return r!.id;
}

export async function updateGroup(userId: string, groupId: string, patch: { name?: string; color?: GroupColor; cadenceDays?: number | null }) {
  const d = await db();
  const g = await one<{ id: string }>(d, "select id from contact_groups where id = $1 and user_id = $2", [checkId(groupId), userId]);
  if (!g) throw new HttpError(404, "That group no longer exists.");
  if (patch.name !== undefined) {
    const name = patch.name.trim().slice(0, 80);
    if (!name) throw new HttpError(400, "Give the group a name.");
    await d.query("update contact_groups set name = $2, updated_at = now() where id = $1", [groupId, name]);
  }
  if (patch.color !== undefined) {
    if (!(patch.color in GROUP_COLORS)) throw new HttpError(400, "bad_color");
    await d.query("update contact_groups set color = $2, updated_at = now() where id = $1", [groupId, patch.color]);
  }
  if (patch.cadenceDays !== undefined) {
    const days = patch.cadenceDays;
    if (days !== null && !(Number.isInteger(days) && days >= 1 && days <= 730)) throw new HttpError(400, "bad_cadence");
    await d.query("update contact_groups set cadence_days = $2, updated_at = now() where id = $1", [groupId, days]);
  }
}

export async function deleteGroup(userId: string, groupId: string) {
  const d = await db();
  await d.query("delete from contact_groups where id = $1 and user_id = $2", [checkId(groupId), userId]);
}

export async function setGroupMembers(userId: string, groupId: string, contactIds: string[], add: boolean) {
  const d = await db();
  await d.tx(async (t) => {
    const g = await one<{ id: string }>(t, "select id from contact_groups where id = $1 and user_id = $2", [checkId(groupId), userId]);
    if (!g) throw new HttpError(404, "That group no longer exists.");
    if (!contactIds.length) return;
    await ownContacts(t, userId, contactIds);
    if (add) {
      await t.query(
        `insert into contact_group_members (group_id, contact_id, user_id)
         select $1, x, $2 from unnest($3::uuid[]) as x on conflict do nothing`,
        [groupId, userId, contactIds],
      );
    } else {
      await t.query("delete from contact_group_members where group_id = $1 and contact_id = any($2::uuid[])", [groupId, contactIds]);
    }
  });
}

export async function groupsOf(userId: string, contactId: string): Promise<Pick<Group, "id" | "name" | "color">[]> {
  const d = await db();
  return d.query(
    `select g.id, g.name, g.color from contact_group_members m join contact_groups g on g.id = m.group_id
      where m.contact_id = $1 and m.user_id = $2 order by g.created_at`,
    [checkId(contactId), userId],
  );
}

// ───────────── related people ─────────────

export async function relatedPeople(userId: string, contactId: string): Promise<PersonRef[]> {
  const d = await db();
  return d.query<PersonRef>(
    `select c.id, coalesce(p.display_name, 'Unnamed') as name, p.avatar_id as "avatarId"
       from contact_relations r
       join contacts c on c.id = case when r.a_id = $1 then r.b_id else r.a_id end
       left join contact_profiles p on p.contact_id = c.id
      where r.user_id = $2 and (r.a_id = $1 or r.b_id = $1) and c.archived_at is null and c.merged_into_id is null
      order by r.created_at`,
    [checkId(contactId), userId],
  );
}

export async function setRelated(userId: string, contactId: string, otherId: string, on: boolean) {
  if (contactId === otherId) throw new HttpError(400, "Pick someone else.");
  const d = await db();
  await ownContacts(d, userId, [contactId, otherId]);
  const [a, b] = [contactId, otherId].sort();
  if (on) await d.query("insert into contact_relations (user_id, a_id, b_id) values ($1,$2,$3) on conflict do nothing", [userId, a, b]);
  else await d.query("delete from contact_relations where a_id = $1 and b_id = $2 and user_id = $3", [a, b, userId]);
}

// ───────────── network strength ─────────────

// Mesh scores strength from emails, meetings and messages. This app only knows what you do here (stars,
// notes, reminders, keep-in-touch rhythms, groups with a rhythm), so it scores those. The words say so in the UI.
export type Strength = "high" | "medium" | "low";

export interface StrengthInputs {
  starred: boolean;
  recentNotes: number; // last 180 days
  keep: boolean;
  cadenceGroup: boolean;
  reminder: boolean;
}

export function strengthOf(s: StrengthInputs): Strength {
  const score = (s.starred ? 2 : 0) + Math.min(s.recentNotes, 3) + (s.keep ? 1 : 0) + (s.cadenceGroup ? 1 : 0) + (s.reminder ? 1 : 0);
  return score >= 3 ? "high" : score >= 1 ? "medium" : "low";
}

export const STRENGTH_LABEL: Record<Strength, string> = { high: "High", medium: "Medium", low: "Low" };

// ───────────── reconnect suggestions ─────────────

export interface ReconnectDue extends PersonRef {
  everyDays: number;
  lastTouch: Date;
}

// People with a rhythm (their own keep-in-touch, or a group's) whose last touch (a note, a finished reminder,
// a reconnect you marked done, or when the rhythm started) is older than the rhythm.
export const loadReconnects = cache((userId: string): Promise<ReconnectDue[]> => memo(`reconnect:${userId}`, async () => {
  const d = await db();
  const rows = await d.query<{ id: string; name: string | null; avatar_id: string | null; every_days: number; last_touch: Date }>(
    `select c.id, p.display_name as name, p.avatar_id,
            coalesce(least(rc.every_days, gm.days), rc.every_days, gm.days) as every_days,
            greatest(n.last_note, r.last_done, c.last_reconnected_at, rc.created_at, gm.added) as last_touch
       from contacts c
       left join contact_profiles p on p.contact_id = c.id
       left join reconnect_cadences rc on rc.contact_id = c.id
       left join (select m.contact_id, min(g.cadence_days) as days, min(m.added_at) as added
                    from contact_group_members m join contact_groups g on g.id = m.group_id
                   where m.user_id = $1 and g.cadence_days is not null group by m.contact_id) gm on gm.contact_id = c.id
       left join (select contact_id, max(created_at) as last_note from contact_notes where user_id = $1 group by contact_id) n on n.contact_id = c.id
       left join (select contact_id, max(done_at) as last_done from reminders where user_id = $1 and done_at is not null group by contact_id) r on r.contact_id = c.id
      where c.user_id = $1 and c.archived_at is null and c.merged_into_id is null
        and (rc.every_days is not null or gm.days is not null)`,
    [userId],
  );
  const now = Date.now();
  return rows
    .filter((r) => new Date(r.last_touch).getTime() + r.every_days * 86_400_000 <= now)
    .sort((a, b) => new Date(a.last_touch).getTime() - new Date(b.last_touch).getTime())
    .map((r) => ({ id: r.id, name: r.name ?? "Unnamed", avatarId: r.avatar_id, everyDays: r.every_days, lastTouch: new Date(r.last_touch) }));
}));

export async function markReconnected(userId: string, contactIds: string[]) {
  const d = await db();
  await d.query("update contacts set last_reconnected_at = now() where user_id = $1 and id = any($2::uuid[])", [userId, contactIds.map(checkId)]);
}

// ───────────── duplicates ─────────────

export interface DuplicateSet {
  key: string;
  people: PersonRow[];
}

// "Rahul ." and "Rahul", "Manu Kumar Jain" and "Manu Jain", "Vimal Singh Singh Rathore" and "Vimal Rathore":
// the same first and last word once punctuation, emoji, initials and repeated words are dropped.
export function nameKey(name: string): string | null {
  const words = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .split(/[\s,|·\-–—]+/)
    .map((w) => w.replace(/[^\p{L}]/gu, ""))
    .filter((w) => w.length > 1 && !["dr", "mr", "ms", "mrs", "ca", "cfa", "phd", "mba"].includes(w));
  const uniq = words.filter((w, i) => words.indexOf(w) === i);
  if (!uniq.length) return null;
  return uniq.length === 1 ? uniq[0] : `${uniq[0]} ${uniq.at(-1)}`;
}

export async function findDuplicates(userId: string, people: PersonRow[]): Promise<DuplicateSet[]> {
  const d = await db();
  const ignored = new Set((await d.query<{ key: string }>("select key from duplicate_ignores where user_id = $1", [userId])).map((r) => r.key));
  const by = new Map<string, PersonRow[]>();
  for (const p of people) {
    const k = nameKey(p.name);
    // A lone first name is too weak to suggest on its own unless the whole name matches exactly.
    if (!k) continue;
    const key = k.includes(" ") ? k : `=${p.name.trim().toLowerCase().replace(/[^\p{L}\s]/gu, "").trim()}`;
    by.set(key, [...(by.get(key) ?? []), p]);
  }
  const sets: DuplicateSet[] = [];
  for (const group of by.values()) {
    if (group.length < 2) continue;
    const key = group.map((p) => p.id).sort().join(",");
    if (ignored.has(key)) continue;
    sets.push({ key, people: group });
  }
  return sets.sort((a, b) => b.people.length - a.people.length || a.people[0].name.localeCompare(b.people[0].name));
}

export async function ignoreDuplicate(userId: string, ids: string[]) {
  const d = await db();
  await ownContacts(d, userId, ids);
  await d.query("insert into duplicate_ignores (user_id, key) values ($1, $2) on conflict do nothing", [userId, [...ids].sort().join(",")]);
}

// Folds the others into `primaryId`: their identifiers, notes, reminders, groups, relations, changes and
// overrides move over, and they're marked merged (hidden everywhere). The profile is rebuilt from all sources.
export async function mergeContacts(userId: string, primaryId: string, otherIds: string[]) {
  const others = [...new Set(otherIds)].filter((x) => x !== primaryId);
  if (!others.length) return;
  const d = await db();
  await d.tx(async (t) => {
    await ownContacts(t, userId, [primaryId, ...others]);
    const ids = others;
    await t.query("update contact_lookups set contact_id = $1, is_primary = false, updated_at = now() where contact_id = any($2::uuid[])", [primaryId, ids]);
    await t.query("update contact_notes set contact_id = $1 where contact_id = any($2::uuid[])", [primaryId, ids]);
    // One open reminder per person: keep the earliest.
    await t.query(
      `delete from reminders where done_at is null and contact_id = any($2::uuid[] || array[$1::uuid])
         and id not in (select id from reminders where done_at is null and contact_id = any($2::uuid[] || array[$1::uuid]) order by due_at limit 1)`,
      [primaryId, ids],
    );
    await t.query("update reminders set contact_id = $1 where contact_id = any($2::uuid[])", [primaryId, ids]);
    await t.query(
      `insert into contact_group_members (group_id, contact_id, user_id, added_at)
       select group_id, $1, user_id, min(added_at) from contact_group_members where contact_id = any($2::uuid[]) group by group_id, user_id
       on conflict do nothing`,
      [primaryId, ids],
    );
    await t.query("delete from contact_group_members where contact_id = any($1::uuid[])", [ids]);
    await t.query(
      `insert into contact_relations (user_id, a_id, b_id)
       select distinct user_id, least(o, $1::uuid), greatest(o, $1::uuid)
         from (select user_id, case when a_id = any($2::uuid[]) then b_id else a_id end as o
                 from contact_relations where a_id = any($2::uuid[]) or b_id = any($2::uuid[])) x
        where o <> $1::uuid and not (o = any($2::uuid[]))
       on conflict do nothing`,
      [primaryId, ids],
    );
    await t.query("delete from contact_relations where a_id = any($1::uuid[]) or b_id = any($1::uuid[])", [ids]);
    await t.query(
      `insert into reconnect_cadences (contact_id, user_id, every_days)
       select $1, user_id, min(every_days) from reconnect_cadences where contact_id = any($2::uuid[]) group by user_id
       on conflict (contact_id) do nothing`,
      [primaryId, ids],
    );
    await t.query(
      `insert into contact_profile_overrides (user_id, contact_id, field_name, value)
       select distinct on (field_name) user_id, $1, field_name, value from contact_profile_overrides where contact_id = any($2::uuid[])
       on conflict (contact_id, field_name) do nothing`,
      [primaryId, ids],
    );
    await t.query("update enrichment_changelog set contact_id = $1 where contact_id = any($2::uuid[])", [primaryId, ids]);
    await t.query("update refresh_jobs set contact_id = $1 where contact_id = any($2::uuid[]) and status in ('done','failed')", [primaryId, ids]);
    await t.query("delete from refresh_jobs where contact_id = any($1::uuid[])", [ids]);
    await t.query(
      `update contacts set starred_at = coalesce(starred_at, (select min(starred_at) from contacts where id = any($2::uuid[]))),
              last_reconnected_at = greatest(last_reconnected_at, (select max(last_reconnected_at) from contacts where id = any($2::uuid[])))
        where id = $1`,
      [primaryId, ids],
    );
    await t.query("update contacts set merged_into_id = $1, updated_at = now() where id = any($2::uuid[])", [primaryId, ids]);
    await rebuildContactProfile(t, userId, primaryId);
  });
}

// ───────────── archive ─────────────

export async function setArchived(userId: string, contactIds: string[], archived: boolean) {
  const d = await db();
  await d.query(
    `update contacts set archived_at = case when $3 then now() end, archived_reason = case when $3 then 'user' end, updated_at = now()
      where user_id = $1 and id = any($2::uuid[]) and merged_into_id is null`,
    [userId, contactIds.map(checkId), archived],
  );
}

export async function loadArchived(userId: string): Promise<(PersonRef & { headline: string | null; archivedAt: Date })[]> {
  const d = await db();
  const rows = await d.query<{ id: string; name: string | null; avatar_id: string | null; headline: string | null; archived_at: Date }>(
    `select c.id, p.display_name as name, p.avatar_id, p.headline, c.archived_at
       from contacts c left join contact_profiles p on p.contact_id = c.id
      where c.user_id = $1 and c.archived_at is not null and c.merged_into_id is null order by c.archived_at desc`,
    [userId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name ?? "Unnamed", avatarId: r.avatar_id, headline: r.headline, archivedAt: r.archived_at }));
}

// ───────────── preferences ─────────────

export interface Prefs {
  showNotes: boolean;
  showFounderWatch: boolean;
  reminderTime: string;
}

export const loadPrefs = cache(async (userId: string): Promise<Prefs> => {
  const d = await db();
  const r = await one<{ show_notes: boolean; show_founder_watch: boolean; reminder_time: string }>(
    d,
    "select show_notes, show_founder_watch, reminder_time from user_prefs where user_id = $1",
    [userId],
  );
  return { showNotes: r?.show_notes ?? true, showFounderWatch: r?.show_founder_watch ?? true, reminderTime: r?.reminder_time ?? "08:00" };
});

export async function savePrefs(userId: string, p: Partial<Prefs>) {
  if (p.reminderTime !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(p.reminderTime)) throw new HttpError(400, "Pick a time like 08:00.");
  const cur = await loadPrefs(userId);
  const next = { ...cur, ...p };
  const d = await db();
  await d.query(
    `insert into user_prefs (user_id, show_notes, show_founder_watch, reminder_time) values ($1,$2,$3,$4)
     on conflict (user_id) do update set show_notes = excluded.show_notes, show_founder_watch = excluded.show_founder_watch,
       reminder_time = excluded.reminder_time, updated_at = now()`,
    [userId, next.showNotes, next.showFounderWatch, next.reminderTime],
  );
}

// ───────────── activity (the account menu) ─────────────

export interface Activity {
  key: string;
  at: Date;
  text: string;
  via: string;
}

export const loadActivity = cache((userId: string): Promise<Activity[]> => memo(`activity:${userId}`, async () => {
  const d = await db();
  const imports = await d.query<{ day: string; at: Date; n: number; one_name: string | null }>(
    `select to_char(c.created_at, 'YYYY-MM-DD') as day, max(c.created_at) as at, count(*)::int as n, min(p.display_name) as one_name
       from contacts c left join contact_profiles p on p.contact_id = c.id
      where c.user_id = $1 and c.created_at > now() - interval '30 days' and c.merged_into_id is null
      group by 1 order by 1 desc limit 8`,
    [userId],
  );
  const merges = await d.query<{ day: string; at: Date; n: number }>(
    `select to_char(updated_at, 'YYYY-MM-DD') as day, max(updated_at) as at, count(*)::int as n
       from contacts where user_id = $1 and merged_into_id is not null and updated_at > now() - interval '30 days'
      group by 1 order by 1 desc limit 4`,
    [userId],
  );
  return [
    ...imports.map((r) => ({
      key: `i${r.day}`,
      at: new Date(r.at),
      text: r.n === 1 ? `${r.one_name ?? "Someone"} was imported` : `${r.n.toLocaleString()} people imported`,
      via: "via LinkedIn",
    })),
    ...merges.map((r) => ({ key: `m${r.day}`, at: new Date(r.at), text: r.n === 1 ? "1 duplicate merged" : `${r.n} duplicates merged`, via: "Duplicates" })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
}));
