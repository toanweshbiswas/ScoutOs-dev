import { buildProfile, type EnrichmentRow, type Override } from "@mesh/core";
import type { Db } from "./db";

// Rebuilds contact_profiles from every enrichment row on the contact's identifiers plus the user's overrides.
// Called inside the transaction that changed the inputs; the advisory lock serialises concurrent rebuilds.
export async function rebuildContactProfile(d: Db, userId: string, contactId: string, extra: { linkedinFetched?: boolean; linkedinPartial?: boolean } = {}) {
  await d.query("select pg_advisory_xact_lock(hashtext($1))", [contactId]);
  const rows = await d.query<EnrichmentRow>(
    // Doubled so the contact's primary identifier can win ties (+1) without ever beating a better source.
    // That matters after a merge: the person you kept keeps their own name and headline.
    `select e.field_name, e.value, e.source, (e.priority * 2 + case when cl.is_primary then 1 else 0 end)::int as priority, e.fetched_at
       from lookup_enrichment e join contact_lookups cl on cl.lookup_id = e.lookup_id
      where cl.contact_id = $1 and e.user_id = $2`,
    [contactId, userId],
  );
  const overrides = await d.query<Override>(
    "select field_name, value from contact_profile_overrides where contact_id = $1 and user_id = $2",
    [contactId, userId],
  );
  const p = buildProfile(rows, overrides);
  const avatarId = /^\/api\/avatars\/([0-9a-f-]{36})$/.exec(p.avatar_url ?? "")?.[1] ?? null;

  await d.query(
    `insert into contact_profiles (contact_id, user_id, first_name, last_name, display_name, headline, location, bio,
        work_history, education, current_company, avatar_id, field_sources, linkedin_fetched_at, linkedin_partial, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13::jsonb, case when $14 then now() end, $15, now())
     on conflict (contact_id) do update set
       first_name = excluded.first_name, last_name = excluded.last_name, display_name = excluded.display_name,
       headline = excluded.headline, location = excluded.location, bio = excluded.bio,
       work_history = excluded.work_history, education = excluded.education, current_company = excluded.current_company,
       avatar_id = excluded.avatar_id, field_sources = excluded.field_sources,
       linkedin_fetched_at = coalesce(excluded.linkedin_fetched_at, contact_profiles.linkedin_fetched_at),
       linkedin_partial = case when $14 then excluded.linkedin_partial else contact_profiles.linkedin_partial end,
       updated_at = now()`,
    [
      contactId, userId, p.first_name, p.last_name, p.display_name, p.headline, p.location, p.bio,
      JSON.stringify(p.work_history), JSON.stringify(p.education), p.current_company, avatarId,
      JSON.stringify(p.field_sources), extra.linkedinFetched ?? false, extra.linkedinPartial ?? false,
    ],
  );
  await d.query("update contacts set updated_at = now() where id = $1", [contactId]);
}
