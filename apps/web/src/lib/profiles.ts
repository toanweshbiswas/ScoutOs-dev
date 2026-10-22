import { buildProfile, type EnrichmentRow, type Override } from "@mesh/core";
import type { Db } from "./db";

type Extra = { linkedinFetched?: boolean; linkedinPartial?: boolean };

// Rebuilds contact_profiles from every enrichment row on the contact's identifiers plus the user's overrides.
// Called inside the transaction that changed the inputs; the advisory lock serialises concurrent rebuilds.
export async function rebuildContactProfile(d: Db, userId: string, contactId: string, extra: Extra = {}) {
  await rebuildContactProfiles(d, userId, [contactId], new Map([[contactId, extra]]));
}

// The same for many contacts in a fixed number of queries (a page of imported connections), so the cost
// doesn't grow with the page: on a hosted server every query is a round trip to the database.
export async function rebuildContactProfiles(d: Db, userId: string, contactIds: string[], extra: Map<string, Extra> = new Map()) {
  const ids = [...new Set(contactIds)].sort(); // a fixed lock order, so two rebuilds can't deadlock
  if (!ids.length) return;
  await d.query("select pg_advisory_xact_lock(hashtext(x)) from unnest($1::text[]) as x", [ids]);
  // Doubled so the contact's primary identifier can win ties (+1) without ever beating a better source.
  // That matters after a merge: the person you kept keeps their own name and headline.
  const rows = await d.query<EnrichmentRow & { contact_id: string }>(
    `select cl.contact_id, e.field_name, e.value, e.source,
            (e.priority * 2 + case when cl.is_primary then 1 else 0 end)::int as priority, e.fetched_at
       from lookup_enrichment e join contact_lookups cl on cl.lookup_id = e.lookup_id
      where cl.contact_id = any($1::uuid[]) and e.user_id = $2`,
    [ids, userId],
  );
  const overrides = await d.query<Override & { contact_id: string }>(
    "select contact_id, field_name, value from contact_profile_overrides where contact_id = any($1::uuid[]) and user_id = $2",
    [ids, userId],
  );
  const byContact = <T extends { contact_id: string }>(list: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of list) m.set(r.contact_id, [...(m.get(r.contact_id) ?? []), r]);
    return m;
  };
  const rowsBy = byContact(rows);
  const overridesBy = byContact(overrides);

  const cols = {
    id: [] as string[], first: [] as (string | null)[], last: [] as (string | null)[], display: [] as (string | null)[],
    headline: [] as (string | null)[], location: [] as (string | null)[], bio: [] as (string | null)[],
    work: [] as string[], education: [] as string[], company: [] as (string | null)[], avatar: [] as (string | null)[],
    sources: [] as string[], fetched: [] as boolean[], partial: [] as boolean[],
  };
  for (const id of ids) {
    const p = buildProfile(rowsBy.get(id) ?? [], overridesBy.get(id) ?? []);
    const e = extra.get(id) ?? {};
    cols.id.push(id);
    cols.first.push(p.first_name);
    cols.last.push(p.last_name);
    cols.display.push(p.display_name);
    cols.headline.push(p.headline);
    cols.location.push(p.location);
    cols.bio.push(p.bio);
    cols.work.push(JSON.stringify(p.work_history));
    cols.education.push(JSON.stringify(p.education));
    cols.company.push(p.current_company);
    cols.avatar.push(/^\/api\/avatars\/([0-9a-f-]{36})$/.exec(p.avatar_url ?? "")?.[1] ?? null);
    cols.sources.push(JSON.stringify(p.field_sources));
    cols.fetched.push(e.linkedinFetched ?? false);
    cols.partial.push(e.linkedinPartial ?? false);
  }

  await d.query(
    `insert into contact_profiles (contact_id, user_id, first_name, last_name, display_name, headline, location, bio,
        work_history, education, current_company, avatar_id, field_sources, linkedin_fetched_at, linkedin_partial, updated_at)
     select x.id, $1, x.first, x.last, x.display, x.headline, x.location, x.bio, x.work::jsonb, x.education::jsonb, x.company,
            x.avatar, x.sources::jsonb, case when x.fetched::boolean then now() end, x.partial::boolean, now()
       from unnest($2::uuid[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[],
                   $11::text[], $12::uuid[], $13::text[], $14::text[], $15::text[])
            as x(id, first, last, display, headline, location, bio, work, education, company, avatar, sources, fetched, partial)
     on conflict (contact_id) do update set
       first_name = excluded.first_name, last_name = excluded.last_name, display_name = excluded.display_name,
       headline = excluded.headline, location = excluded.location, bio = excluded.bio,
       work_history = excluded.work_history, education = excluded.education, current_company = excluded.current_company,
       avatar_id = excluded.avatar_id, field_sources = excluded.field_sources,
       linkedin_fetched_at = coalesce(excluded.linkedin_fetched_at, contact_profiles.linkedin_fetched_at),
       linkedin_partial = case when excluded.linkedin_fetched_at is not null then excluded.linkedin_partial else contact_profiles.linkedin_partial end,
       updated_at = now()`,
    [
      userId, cols.id, cols.first, cols.last, cols.display, cols.headline, cols.location, cols.bio, cols.work,
      // Flags go as text: postgres.js can't send a JS array of booleans as boolean[].
      cols.education, cols.company, cols.avatar, cols.sources, cols.fetched.map(String), cols.partial.map(String),
    ],
  );
  await d.query("update contacts set updated_at = now() where id = any($1::uuid[])", [ids]);
}
