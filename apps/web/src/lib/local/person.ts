import type { PowerSyncDatabase } from "@powersync/web";
import type { ChangeRow, EducationItem, WorkItem } from "@mesh/core";
import { signalsFrom, type ChangeBatch, type PersonRef } from "../people-model";
import { buildPersonPage, recheckFor, type PersonPage, type RecheckRules } from "../person-model";

// One person from the Mac app's on-device copy, built by the same code as the server's loadPerson (lib/feed.ts),
// so the page and panel can't drift apart. Tables whose sync id is the contact id (contact_profiles,
// reconnect_cadences) are read by id, which SQLite can always look up by index (see lib/local/people.ts).

export const PERSON_TABLES = [
  "contacts",
  "contact_profiles",
  "contact_lookups",
  "lookups",
  "social_edges",
  "contact_notes",
  "reminders",
  "reconnect_cadences",
  "refresh_jobs",
  "enrichment_changelog",
  "feed_item_state",
  "lookup_enrichment",
  "contact_group_members",
  "contact_groups",
  "contact_relations",
];

const json = <T>(v: unknown): T | null => {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") return v as T;
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
};

export interface LocalPerson {
  p: PersonPage | null;
  ahead: number | null; // place in the LinkedIn fetch queue, when queued
}

export async function loadPersonLocal(db: PowerSyncDatabase, id: string, opts: { feedDays: number; recheck: RecheckRules }): Promise<LocalPerson> {
  const c = await db.getOptional<Record<string, unknown>>(
    `select c.id, c.created_at, (c.archived_at is not null) as archived, c.merged_into_id as merged_into, (c.starred_at is not null) as starred,
            p.display_name as name, p.headline, p.location, p.bio, p.avatar_id, p.work_history as work, p.education, p.field_sources,
            p.linkedin_fetched_at as fetched_at, p.linkedin_partial as partial
       from contacts c left join contact_profiles p on p.id = c.id
      where c.id = ?`,
    [id],
  );
  if (!c) return { p: null, ahead: null };
  const [li, notes, reminder, keep, job, batches, doneKeys, skills, groups, related, activity] = await Promise.all([
    db.getOptional<{ value: string; match_key: string; connected_at: string | null }>(
      `select l.value, l.match_key, e.connected_at from contact_lookups cl join lookups l on l.id = cl.lookup_id
         left join social_edges e on e.lookup_id = l.id and e.platform = 'linkedin'
        where cl.contact_id = ? and l.type = 'linkedin' order by cl.is_primary desc limit 1`,
      [id],
    ),
    db.getAll<{ id: string; body: string; created_at: string }>("select id, body, created_at from contact_notes where contact_id = ? order by created_at desc", [id]),
    db.getOptional<{ id: string; due_at: string }>("select id, due_at from reminders where contact_id = ? and done_at is null", [id]),
    db.getOptional<{ every_days: number }>("select every_days from reconnect_cadences where id = ?", [id]),
    db.getOptional<{ status: string }>("select status from refresh_jobs where contact_id = ? order by created_at desc limit 1", [id]),
    // The feed's change batches for this person (same window and grouping as the server's feed).
    db.getAll<Record<string, unknown>>(
      `select c.contact_id, max(c.created_at) as at, p.display_name as name, p.avatar_id, p.location,
              json_group_array(json_object('field_name', c.field_name, 'kind', c.kind,
                                           'old_value', json(c.old_value), 'new_value', json(c.new_value))) as rows
         from enrichment_changelog c
         join contacts k on k.id = c.contact_id and k.archived_at is null and k.merged_into_id is null
         left join contact_profiles p on p.id = c.contact_id
        where c.contact_id = ? and julianday(c.created_at) > julianday('now', ?)
        group by c.contact_id, substr(c.created_at, 1, 16), p.display_name, p.avatar_id, p.location`,
      [id, `-${opts.feedDays} days`],
    ),
    db.getAll<{ key: string }>("select key from feed_item_state where key like ?", [`c:${id}:%`]),
    db.getOptional<{ value: string }>(
      `select e.value from contact_lookups cl join lookup_enrichment e on e.lookup_id = cl.lookup_id and e.field_name = 'skills'
        where cl.contact_id = ? order by e.fetched_at desc limit 1`,
      [id],
    ),
    db.getAll<{ id: string; name: string; color: string; cadence_days: number | null }>(
      `select g.id, g.name, g.color, g.cadence_days from contact_group_members m join contact_groups g on g.id = m.group_id
        where m.contact_id = ? order by g.created_at`,
      [id],
    ),
    db.getAll<PersonRef>(
      `select c.id, coalesce(p.display_name, 'Unnamed') as name, p.avatar_id as avatarId
         from contact_relations r
         join contacts c on c.id = case when r.a_id = ? then r.b_id else r.a_id end
         left join contact_profiles p on p.id = c.id
        where (r.a_id = ? or r.b_id = ?) and c.archived_at is null and c.merged_into_id is null
        order by r.created_at`,
      [id, id, id],
    ),
    // For the re-check tier: their latest change, note or reminder.
    db.getOptional<{ at: string | null }>(
      `select max(at) as at from (
         select max(created_at) as at from enrichment_changelog where contact_id = ?
         union all select max(created_at) from contact_notes where contact_id = ?
         union all select max(created_at) from reminders where contact_id = ?)`,
      [id, id, id],
    ),
  ]);
  const done = new Set(doneKeys.map((d) => d.key));
  const changeBatches: ChangeBatch[] = batches.map((b) => ({
    contact_id: String(b.contact_id),
    at: String(b.at),
    name: (b.name as string | null) ?? null,
    avatar_id: (b.avatar_id as string | null) ?? null,
    location: (b.location as string | null) ?? null,
    rows: json<ChangeRow[]>(b.rows) ?? [],
  }));
  const signals = signalsFrom(changeBatches).map((s) => ({ ...s, kind: "signal" as const, done: done.has(s.key) }));
  const starred = Boolean(c.starred);
  const archived = Boolean(c.archived);
  const merged = c.merged_into ? String(c.merged_into) : null;
  const p = buildPersonPage({
    c: {
      id: String(c.id),
      created_at: String(c.created_at),
      starred,
      name: (c.name as string | null) ?? null,
      headline: (c.headline as string | null) ?? null,
      location: (c.location as string | null) ?? null,
      bio: (c.bio as string | null) ?? null,
      avatar_id: (c.avatar_id as string | null) ?? null,
      work: json<WorkItem[]>(c.work),
      education: json<EducationItem[]>(c.education),
      field_sources: json<Record<string, string>>(c.field_sources),
      fetched_at: (c.fetched_at as string | null) ?? null,
      partial: Boolean(c.partial),
      archived,
      merged_into: merged,
    },
    li: li ?? null,
    notes,
    reminder: reminder ?? null,
    keep: keep ?? null,
    // The error text isn't synced to devices; the status is what the page shows.
    job: job ? { status: job.status, error: null } : null,
    signals: signals.sort((a, b) => b.at.getTime() - a.at.getTime()),
    recheck: recheckFor(opts.recheck, {
      fetchedAt: (c.fetched_at as string | null) ?? null,
      archived,
      merged: merged !== null,
      hasLinkedIn: Boolean(li),
      starred,
      keep: Boolean(keep),
      lastActivityAt: activity?.at ?? null,
    }),
    skills: json<string[]>(skills?.value),
    groups,
    related,
  });

  // Their place in the LinkedIn fetch queue, in the order the server hands jobs out (priority, then oldest).
  let ahead: number | null = null;
  if (job?.status === "queued") {
    const r = await db.getOptional<{ n: number }>(
      `with mine as (select priority, created_at from refresh_jobs where contact_id = ? and status = 'queued')
       select count(*) as n from refresh_jobs j, mine
        where j.status in ('queued', 'leased') and j.contact_id <> ?
          and (j.status = 'leased' or j.priority > mine.priority or (j.priority = mine.priority and j.created_at < mine.created_at))`,
      [id, id],
    );
    ahead = r ? Number(r.n) : null;
  }
  return { p, ahead };
}
