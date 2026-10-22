import type { PowerSyncDatabase } from "@powersync/web";
import type { ChangeRow, WorkItem } from "@mesh/core";
import { buildPeople, groupDuplicates, signalsFrom, type ChangeBatch, type DuplicateSet, type PersonRaw, type PersonRow } from "../people-model";

// The people list from the Mac app's on-device copy (PowerSync's SQLite), built by the same code as the server's
// (lib/people-model.ts), so the two can't drift apart. Mirrors loadPeopleUncached and the feed's change batches
// in lib/feed.ts; SQLite has no DISTINCT ON, so "latest per contact" uses row_number(). Times arrive as ISO text,
// compared with julianday(); JSON arrives as text.
//
// Joins on the device: SQLite won't use PowerSync's column indexes for a LEFT JOIN through its table views (a
// 3,367 × 3,367 scan, ~40 s), so tables whose sync id is the contact id (contact_profiles, reconnect_cadences;
// see powersync/sync-streams.yaml) are joined on id, which is the primary key.

// Tables whose changes can change the list (the screen recomputes when any of them changes).
export const PEOPLE_TABLES = [
  "contacts",
  "contact_profiles",
  "contact_notes",
  "reconnect_cadences",
  "contact_group_members",
  "contact_groups",
  "reminders",
  "contact_lookups",
  "lookup_enrichment",
  "lookups",
  "enrichment_changelog",
  "duplicate_ignores",
];

const PEOPLE_SQL = `
  select c.id, p.display_name as name, p.headline, p.location, p.avatar_id,
         (c.starred_at is not null) as starred, (p.linkedin_fetched_at is not null) as fetched, p.linkedin_partial as partial, p.work_history as work, c.created_at,
         (nn.contact_id is not null) as has_notes, coalesce(nn.recent, 0) as recent_notes, li.match_key as slug, sk.value as skills,
         (rc.contact_id is not null) as keep, (cg.contact_id is not null) as cadence_group, (rm.contact_id is not null) as reminder
    from contacts c
    left join contact_profiles p on p.id = c.id
    left join (select contact_id, sum(julianday(created_at) > julianday('now', '-180 days')) as recent
                 from contact_notes group by contact_id) nn on nn.contact_id = c.id
    left join reconnect_cadences rc on rc.id = c.id
    left join (select distinct m.contact_id from contact_group_members m join contact_groups g on g.id = m.group_id
                where g.cadence_days is not null) cg on cg.contact_id = c.id
    left join (select distinct contact_id from reminders where done_at is null) rm on rm.contact_id = c.id
    left join (select contact_id, value from (
                 select cl.contact_id, e.value, row_number() over (partition by cl.contact_id order by e.fetched_at desc) as n
                   from contact_lookups cl join lookup_enrichment e on e.lookup_id = cl.lookup_id and e.field_name = 'skills')
                where n = 1) sk on sk.contact_id = c.id
    left join (select contact_id, match_key from (
                 select cl.contact_id, l.match_key, row_number() over (partition by cl.contact_id order by cl.is_primary desc) as n
                   from contact_lookups cl join lookups l on l.id = cl.lookup_id and l.type = 'linkedin')
                where n = 1) li on li.contact_id = c.id
   where c.archived_at is null and c.merged_into_id is null`;

// One refresh of one person writes all its changes in the same minute: one feed card (as on the server).
export const BATCHES_SQL = `
  select c.contact_id, max(c.created_at) as at, p.display_name as name, p.avatar_id, p.location,
         json_group_array(json_object('field_name', c.field_name, 'kind', c.kind,
                                      'old_value', json(c.old_value), 'new_value', json(c.new_value))) as rows
    from enrichment_changelog c
    join contacts k on k.id = c.contact_id and k.archived_at is null and k.merged_into_id is null
    left join contact_profiles p on p.id = c.contact_id
   where julianday(c.created_at) > julianday('now', ?)
   group by c.contact_id, substr(c.created_at, 1, 16), p.display_name, p.avatar_id, p.location`;

export const json = <T>(v: unknown): T | null => {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") return v as T;
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
};

export interface LocalPeople {
  people: PersonRow[];
  duplicates: DuplicateSet[];
}

export async function loadPeopleLocal(db: PowerSyncDatabase, feedDays: number): Promise<LocalPeople> {
  const [rows, batches, ignores] = await Promise.all([
    db.getAll<Record<string, unknown>>(PEOPLE_SQL),
    db.getAll<Record<string, unknown>>(BATCHES_SQL, [`-${feedDays} days`]),
    db.getAll<{ key: string }>("select key from duplicate_ignores"),
  ]);
  const raw: PersonRaw[] = rows.map((r) => ({
    id: String(r.id),
    name: (r.name as string | null) ?? null,
    slug: (r.slug as string | null) ?? null,
    headline: (r.headline as string | null) ?? null,
    location: (r.location as string | null) ?? null,
    avatar_id: (r.avatar_id as string | null) ?? null,
    starred: Boolean(r.starred),
    fetched: Boolean(r.fetched),
    partial: r.partial === 1 || r.partial === true || r.partial === "1" || r.partial === "true",
    has_notes: Boolean(r.has_notes),
    work: json<WorkItem[]>(r.work),
    skills: json<string[]>(r.skills),
    recent_notes: Number(r.recent_notes ?? 0),
    keep: Boolean(r.keep),
    cadence_group: Boolean(r.cadence_group),
    reminder: Boolean(r.reminder),
    created_at: String(r.created_at),
  }));
  const changeBatches: ChangeBatch[] = batches.map((b) => ({
    contact_id: String(b.contact_id),
    at: String(b.at),
    name: (b.name as string | null) ?? null,
    avatar_id: (b.avatar_id as string | null) ?? null,
    location: (b.location as string | null) ?? null,
    rows: json<ChangeRow[]>(b.rows) ?? [],
  }));
  const people = buildPeople(raw, signalsFrom(changeBatches));
  return { people, duplicates: groupDuplicates(people, new Set(ignores.map((i) => i.key))) };
}
