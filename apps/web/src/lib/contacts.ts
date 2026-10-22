import { linkedInSlug, linkedInUrl, type EducationItem, type FieldName, type Source, type WorkItem } from "@mesh/core";
import { db, one, type Db } from "./db";
import { HttpError } from "./http";
import { rebuildContactProfile } from "./profiles";

// Finds or creates the contact behind a LinkedIn handle. Matches on the stable member id first, so a
// renamed profile URL updates the existing identifier instead of creating a duplicate person.
export async function ensureLinkedInContact(
  t: Db,
  userId: string,
  slug: string,
  memberId: string | null,
  source: "manual" | "linkedin_ext",
): Promise<{ contactId: string; lookupId: string; isNew: boolean }> {
  let lookupId: string | undefined;
  if (memberId) {
    const byMember = await one<{ id: string; match_key: string }>(
      t,
      "select id, match_key from lookups where user_id = $1 and type = 'linkedin' and linkedin_member_id = $2",
      [userId, memberId],
    );
    if (byMember) {
      lookupId = byMember.id;
      if (byMember.match_key !== slug) {
        const taken = await one(t, "select 1 from lookups where user_id = $1 and type = 'linkedin' and match_key = $2", [userId, slug]);
        if (!taken) {
          await t.query("update lookups set match_key = $2, value = $3, updated_at = now() where id = $1", [lookupId, slug, linkedInUrl(slug)]);
        }
      }
    }
  }
  if (!lookupId) {
    lookupId = (await one<{ id: string }>(
      t,
      `insert into lookups (user_id, type, value, match_key, linkedin_member_id) values ($1, 'linkedin', $2, $3, $4)
       on conflict (user_id, type, match_key)
       do update set linkedin_member_id = coalesce(excluded.linkedin_member_id, lookups.linkedin_member_id), updated_at = now()
       returning id`,
      [userId, linkedInUrl(slug), slug, memberId],
    ))!.id;
  }
  const existing = await one<{ contact_id: string }>(t, "select contact_id from contact_lookups where lookup_id = $1", [lookupId]);
  if (existing) return { contactId: existing.contact_id, lookupId, isNew: false };
  const contactId = (await one<{ id: string }>(t, "insert into contacts (user_id) values ($1) returning id", [userId]))!.id;
  await t.query(
    "insert into contact_lookups (user_id, contact_id, lookup_id, source, is_primary) values ($1, $2, $3, $4, true)",
    [userId, contactId, lookupId, source],
  );
  return { contactId, lookupId, isNew: true };
}

// ensureLinkedInContact for a whole page of people in a fixed number of queries (plus one per renamed handle,
// which is rare). Returns one entry per input, in order.
export async function ensureLinkedInContacts(
  t: Db,
  userId: string,
  people: { slug: string; memberId: string | null }[],
  source: "manual" | "linkedin_ext",
): Promise<{ contactId: string; lookupId: string; isNew: boolean }[]> {
  if (!people.length) return [];
  const slugs = [...new Set(people.map((p) => p.slug))];
  const memberIds = [...new Set(people.map((p) => p.memberId).filter((m): m is string => Boolean(m)))];
  const known = await t.query<{ id: string; match_key: string; linkedin_member_id: string | null }>(
    `select id, match_key, linkedin_member_id from lookups
      where user_id = $1 and type = 'linkedin' and (match_key = any($2::text[]) or linkedin_member_id = any($3::text[]))`,
    [userId, slugs, memberIds],
  );
  const byMember = new Map(known.filter((l) => l.linkedin_member_id).map((l) => [l.linkedin_member_id!, l]));
  const bySlug = new Map(known.map((l) => [l.match_key, l]));

  // Same order of preference as ensureLinkedInContact: the stable member id, then the handle.
  const lookupFor = new Map<string, string>(); // slug -> lookup id
  for (const p of people) {
    const m = p.memberId ? byMember.get(p.memberId) : undefined;
    if (m) {
      if (m.match_key !== p.slug && !bySlug.has(p.slug)) {
        await t.query("update lookups set match_key = $2, value = $3, updated_at = now() where id = $1", [m.id, p.slug, linkedInUrl(p.slug)]);
        bySlug.set(p.slug, { ...m, match_key: p.slug });
      }
      lookupFor.set(p.slug, m.id);
    } else if (bySlug.has(p.slug)) {
      lookupFor.set(p.slug, bySlug.get(p.slug)!.id);
    }
  }
  const missing = people.filter((p, i, all) => !lookupFor.has(p.slug) && all.findIndex((q) => q.slug === p.slug) === i);
  if (missing.length) {
    const created = await t.query<{ id: string; match_key: string }>(
      `insert into lookups (user_id, type, value, match_key, linkedin_member_id)
       select $1, 'linkedin', x.value, x.slug, x.member from unnest($2::text[], $3::text[], $4::text[]) as x(value, slug, member)
       on conflict (user_id, type, match_key)
       do update set linkedin_member_id = coalesce(excluded.linkedin_member_id, lookups.linkedin_member_id), updated_at = now()
       returning id, match_key`,
      [userId, missing.map((p) => linkedInUrl(p.slug)), missing.map((p) => p.slug), missing.map((p) => p.memberId)],
    );
    for (const c of created) lookupFor.set(c.match_key, c.id);
  }
  // Wherever a person turned up with no member id earlier, record it now (unless another identifier already
  // has it; the handle still identifies them).
  const fill = people.filter((p, i, all) => p.memberId && !byMember.has(p.memberId) && all.findIndex((q) => q.memberId === p.memberId) === i);
  if (fill.length) {
    await t.query(
      `update lookups l set linkedin_member_id = x.member, updated_at = now()
         from unnest($2::uuid[], $3::text[]) as x(id, member)
        where l.id = x.id and l.user_id = $1 and l.linkedin_member_id is null
          and not exists (select 1 from lookups o where o.user_id = $1 and o.type = 'linkedin' and o.linkedin_member_id = x.member)`,
      [userId, fill.map((p) => lookupFor.get(p.slug)!), fill.map((p) => p.memberId!)],
    );
  }

  const lookupIds = [...new Set(people.map((p) => lookupFor.get(p.slug)!))];
  const linked = await t.query<{ lookup_id: string; contact_id: string }>(
    "select lookup_id, contact_id from contact_lookups where lookup_id = any($1::uuid[])",
    [lookupIds],
  );
  const contactFor = new Map(linked.map((r) => [r.lookup_id, r.contact_id]));
  const orphans = lookupIds.filter((id) => !contactFor.has(id));
  const fresh = new Set<string>();
  if (orphans.length) {
    const contacts = await t.query<{ id: string }>(
      "insert into contacts (user_id) select $1 from generate_series(1, $2::int) returning id",
      [userId, orphans.length],
    );
    orphans.forEach((lookupId, i) => {
      contactFor.set(lookupId, contacts[i].id);
      fresh.add(lookupId);
    });
    await t.query(
      `insert into contact_lookups (user_id, contact_id, lookup_id, source, is_primary)
       select $1, x.contact, x.lookup, $4, true from unnest($2::uuid[], $3::uuid[]) as x(contact, lookup)`,
      [userId, orphans.map((id) => contactFor.get(id)!), orphans, source],
    );
  }
  return people.map((p) => {
    const lookupId = lookupFor.get(p.slug)!;
    return { contactId: contactFor.get(lookupId)!, lookupId, isNew: fresh.has(lookupId) };
  });
}

// queueRefresh for many contacts at once (their primary LinkedIn identifier), e.g. a page of imported connections.
export async function queueRefreshes(t: Db, userId: string, contactIds: string[], reason: "user" | "stale" | "import") {
  if (!contactIds.length) return;
  const priority = reason === "user" ? 100 : reason === "import" ? 50 : 30;
  await t.query(
    `insert into refresh_jobs (user_id, contact_id, lookup_id, reason, priority)
     select distinct on (cl.contact_id) $1, cl.contact_id, cl.lookup_id, $3, $4
       from contact_lookups cl join lookups l on l.id = cl.lookup_id
      where cl.contact_id = any($2::uuid[]) and cl.user_id = $1 and l.type = 'linkedin'
      order by cl.contact_id, cl.is_primary desc
     on conflict (contact_id) where status in ('queued','leased')
     do update set reason = case when excluded.reason = 'user' then 'user' else refresh_jobs.reason end,
                   priority = greatest(refresh_jobs.priority, excluded.priority), updated_at = now()`,
    [userId, contactIds, reason, priority],
  );
}

// Adds a contact from a LinkedIn URL (or reuses the one that already owns that handle) and queues a refresh.
export async function addContactFromLinkedIn(userId: string, input: string): Promise<string> {
  const slug = linkedInSlug(input);
  if (!slug) throw new HttpError(400, "invalid_linkedin_url", "That doesn't look like a linkedin.com/in/… profile URL.");
  const d = await db();
  return d.tx(async (t) => {
    const { contactId, isNew } = await ensureLinkedInContact(t, userId, slug, null, "manual");
    if (isNew) await rebuildContactProfile(t, userId, contactId);
    await queueRefresh(t, userId, contactId, "user");
    return contactId;
  });
}

// One open job per contact (partial unique index); a user click upgrades a queued stale/import job.
export async function queueRefresh(t: Db, userId: string, contactId: string, reason: "user" | "stale" | "import") {
  const lookup = await one<{ lookup_id: string }>(
    t,
    `select cl.lookup_id from contact_lookups cl join lookups l on l.id = cl.lookup_id
      where cl.contact_id = $1 and cl.user_id = $2 and l.type = 'linkedin' order by cl.is_primary desc limit 1`,
    [contactId, userId],
  );
  if (!lookup) throw new HttpError(400, "no_linkedin", "This contact has no LinkedIn profile.");
  const priority = reason === "user" ? 100 : reason === "import" ? 50 : 30;
  await t.query(
    `insert into refresh_jobs (user_id, contact_id, lookup_id, reason, priority) values ($1, $2, $3, $4, $5)
     on conflict (contact_id) where status in ('queued','leased')
     do update set reason = case when excluded.reason = 'user' then 'user' else refresh_jobs.reason end,
                   priority = greatest(refresh_jobs.priority, excluded.priority), updated_at = now()`,
    [userId, contactId, lookup.lookup_id, reason, priority],
  );
}

// Opening a contact whose full profile hasn't been fetched moves it to the front of the queue.
export async function prioritizeIfPending(userId: string, contactId: string) {
  const d = await db();
  await d.query(
    `update refresh_jobs set reason = 'user', priority = 100, updated_at = now()
      where contact_id = $1 and user_id = $2 and status = 'queued' and reason <> 'user'`,
    [contactId, userId],
  );
}

// Jobs that run before this one, in the same order the lease hands them out.
export async function queuePosition(userId: string, contactId: string): Promise<number | null> {
  const d = await db();
  const row = await one<{ ahead: number }>(
    d,
    `with mine as (select priority, created_at from refresh_jobs where contact_id = $2 and user_id = $1 and status = 'queued')
     select count(*)::int as ahead from refresh_jobs j, mine
      where j.user_id = $1 and j.status in ('queued', 'leased') and j.contact_id <> $2
        and (j.status = 'leased'
             or (j.priority, -extract(epoch from j.created_at)) > (mine.priority, -extract(epoch from mine.created_at)))`,
    [userId, contactId],
  );
  return row ? row.ahead : null;
}

export async function requestRefresh(userId: string, contactId: string) {
  const d = await db();
  await d.tx((t) => queueRefresh(t, userId, contactId, "user"));
}

export const OVERRIDABLE: FieldName[] = ["first_name", "last_name", "headline", "location", "bio"];

export async function setOverride(userId: string, contactId: string, field: FieldName, value: string | null) {
  if (!OVERRIDABLE.includes(field)) throw new HttpError(400, "field_not_overridable");
  const d = await db();
  await d.tx(async (t) => {
    const owns = await one(t, "select 1 from contacts where id = $1 and user_id = $2", [contactId, userId]);
    if (!owns) throw new HttpError(404, "not_found");
    if (value === null || value.trim() === "") {
      await t.query("delete from contact_profile_overrides where contact_id = $1 and field_name = $2", [contactId, field]);
    } else {
      await t.query(
        `insert into contact_profile_overrides (user_id, contact_id, field_name, value) values ($1, $2, $3, $4::jsonb)
         on conflict (contact_id, field_name) do update set value = excluded.value, updated_at = now()`,
        [userId, contactId, field, JSON.stringify(value.trim())],
      );
    }
    await rebuildContactProfile(t, userId, contactId);
  });
}

// ───────────── reads for the pages ─────────────

export interface ContactRow {
  id: string;
  display_name: string | null;
  headline: string | null;
  current_company: string | null;
  avatar_id: string | null;
  slug: string | null;
  linkedin_fetched_at: Date | null;
  job_status: string | null;
  role_count: number;
}

export async function listContacts(userId: string): Promise<ContactRow[]> {
  const d = await db();
  return d.query<ContactRow>(
    `select c.id, p.display_name, p.headline, p.current_company, p.avatar_id, p.linkedin_fetched_at,
            coalesce(jsonb_array_length(p.work_history), 0)::int as role_count,
            (select l.match_key from contact_lookups cl join lookups l on l.id = cl.lookup_id
              where cl.contact_id = c.id and l.type = 'linkedin' order by cl.is_primary desc limit 1) as slug,
            (select j.status from refresh_jobs j where j.contact_id = c.id order by j.created_at desc limit 1) as job_status
       from contacts c left join contact_profiles p on p.contact_id = c.id
      where c.user_id = $1 and c.archived_at is null and c.merged_into_id is null
      order by c.updated_at desc limit 200`,
    [userId],
  );
}

export interface ContactDetail {
  id: string;
  profile: {
    first_name: string | null;
    last_name: string | null;
    display_name: string | null;
    headline: string | null;
    location: string | null;
    bio: string | null;
    work_history: WorkItem[];
    education: EducationItem[];
    current_company: string | null;
    avatar_id: string | null;
    field_sources: Partial<Record<FieldName, Source>>;
    linkedin_fetched_at: Date | null;
    linkedin_partial: boolean;
  } | null;
  lookups: { type: string; value: string; source: string; is_primary: boolean; linkedin_member_id: string | null }[];
  overrides: Partial<Record<FieldName, string>>;
  sources: { field_name: string; source: string; priority: number; fetched_at: Date; value: unknown }[];
  job: { status: string; reason: string; error: string | null; created_at: Date; finished_at: Date | null } | null;
  account: { status: string; paused_until: Date | null } | null;
  changelog: { field_name: string; kind: string; old_value: unknown; new_value: unknown; is_notable: boolean; created_at: Date }[];
}

export async function getContact(userId: string, contactId: string): Promise<ContactDetail | null> {
  const d = await db();
  const c = await one<{ id: string }>(d, "select id from contacts where id = $1 and user_id = $2", [contactId, userId]);
  if (!c) return null;
  const [profile, lookups, overrides, sources, job, account, changelog] = await Promise.all([
    one<NonNullable<ContactDetail["profile"]>>(d, "select * from contact_profiles where contact_id = $1", [contactId]),
    d.query<ContactDetail["lookups"][number]>(
      `select l.type, l.value, cl.source, cl.is_primary, l.linkedin_member_id from contact_lookups cl
         join lookups l on l.id = cl.lookup_id where cl.contact_id = $1 order by cl.is_primary desc, l.type`,
      [contactId],
    ),
    d.query<{ field_name: FieldName; value: string }>("select field_name, value from contact_profile_overrides where contact_id = $1", [contactId]),
    d.query<ContactDetail["sources"][number]>(
      `select e.field_name, e.source, e.priority, e.fetched_at, e.value from lookup_enrichment e
         join contact_lookups cl on cl.lookup_id = e.lookup_id where cl.contact_id = $1 order by e.field_name, e.priority desc`,
      [contactId],
    ),
    one<NonNullable<ContactDetail["job"]>>(
      d,
      "select status, reason, error, created_at, finished_at from refresh_jobs where contact_id = $1 order by created_at desc limit 1",
      [contactId],
    ),
    one<NonNullable<ContactDetail["account"]>>(d, "select status, paused_until from linkedin_accounts where user_id = $1", [userId]),
    d.query<ContactDetail["changelog"][number]>(
      "select field_name, kind, old_value, new_value, is_notable, created_at from enrichment_changelog where contact_id = $1 order by created_at desc limit 50",
      [contactId],
    ),
  ]);
  return {
    id: c.id,
    profile: profile ?? null,
    lookups,
    overrides: Object.fromEntries(overrides.map((o) => [o.field_name, o.value])),
    sources,
    job: job ?? null,
    account: account ?? null,
    changelog,
  };
}

export interface LinkedInAccountRow {
  status: string;
  paused_until: Date | null;
  profiles_fetched_today: number;
  daily_cap: number;
  cap_day: string | null;
  last_lease_at: Date | null;
  connections_total: number | null;
  connections_fetched: number;
  connections_sync_started_at: Date | null;
  connections_sync_requested: boolean;
  last_connections_sync_at: Date | null;
  connections_new_last_sync: number | null;
  auto_refresh_profiles: boolean;
  bound_slug: string | null;
  bound_name: string | null;
  bound_member_id: string | null;
  bound_at: Date | null;
  rejected_slug: string | null;
}

export async function linkedInSettings(userId: string) {
  const d = await db();
  const [account, devices, queue] = await Promise.all([
    one<LinkedInAccountRow>(
      d,
      `select status, paused_until, profiles_fetched_today, daily_cap, to_char(cap_day, 'YYYY-MM-DD') as cap_day, last_lease_at,
              connections_total, connections_fetched, connections_sync_started_at, connections_sync_requested,
              last_connections_sync_at, connections_new_last_sync, auto_refresh_profiles,
              bound_slug, bound_name, bound_member_id, bound_at, rejected_slug
         from linkedin_accounts where user_id = $1`,
      [userId],
    ),
    d.query<{ id: string; label: string | null; last_seen_at: Date | null; created_at: Date; linkedin_slug: string | null; linkedin_name: string | null; linkedin_member_id: string | null }>(
      `select id, label, last_seen_at, created_at, linkedin_slug, linkedin_name, linkedin_member_id from extension_devices
        where user_id = $1 and revoked_at is null order by last_seen_at desc nulls last limit 10`,
      [userId],
    ),
    d.query<{ status: string; n: number }>(
      "select status, count(*)::int as n from refresh_jobs where user_id = $1 group by status",
      [userId],
    ),
  ]);
  return { account, devices, queue: Object.fromEntries(queue.map((q) => [q.status, q.n])) as Record<string, number> };
}

export async function revokeDevice(userId: string, deviceId: string) {
  const d = await db();
  await d.query("update extension_devices set revoked_at = now() where id = $1 and user_id = $2", [deviceId, userId]);
}
