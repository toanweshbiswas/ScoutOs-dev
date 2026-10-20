import { db, one } from "@/lib/db";
import { devUser } from "@/lib/dev";

// Dev only, signed in: pipeline counts for your own account (no names or profile content).
export async function GET() {
  const userId = await devUser({ mockOnly: false });
  if (userId instanceof Response) return userId;
  const d = await db();
  const row = await one(
    d,
    `select count(distinct c.id)::int as contacts,
            count(distinct p.contact_id) filter (where p.linkedin_fetched_at is not null)::int as full_profiles,
            count(distinct p.contact_id) filter (where jsonb_array_length(p.work_history) > 0)::int as with_experience,
            count(distinct p.contact_id) filter (where jsonb_array_length(p.education) > 0)::int as with_education,
            (select count(*)::int from refresh_jobs j where j.user_id = $1 and j.status = 'queued') as queued,
            (select count(*)::int from refresh_jobs j where j.user_id = $1 and j.status = 'failed') as failed,
            (select row_to_json(a) from (select status, user_paused, profiles_fetched_today, daily_cap, paused_until, last_lease_at
                                          from linkedin_accounts where user_id = $1) a) as account
       from contacts c left join contact_profiles p on p.contact_id = c.id
      where c.user_id = $1 and c.archived_at is null`,
    [userId],
  );
  const recentErrors = await d.query(
    `select j.reason, j.status, j.error, j.attempts, l.match_key as handle, j.updated_at
       from refresh_jobs j join lookups l on l.id = j.lookup_id
      where j.user_id = $1 and j.error is not null order by j.updated_at desc limit 5`,
    [userId],
  );
  // Shape of the most recently fetched full profiles: what came through, not the content.
  const recentProfiles = await d.query(
    `select l.match_key as handle, p.linkedin_fetched_at as fetched_at, p.linkedin_partial as partial,
            p.display_name is not null as has_name, p.headline is not null as has_headline, p.location is not null as has_location,
            p.bio is not null as has_about, p.avatar_id is not null as has_photo,
            jsonb_array_length(p.work_history) as roles, jsonb_array_length(p.education) as schools,
            (select count(*) from jsonb_array_elements(p.work_history) w where w->>'start_date' is null)::int as roles_without_dates,
            (select count(*) from jsonb_array_elements(p.work_history) w where w->>'description' ilike 'skills:%')::int as skills_as_description
       from contact_profiles p
       join contact_lookups cl on cl.contact_id = p.contact_id
       join lookups l on l.id = cl.lookup_id and l.type = 'linkedin'
      where p.user_id = $1 and p.linkedin_fetched_at > now() - interval '1 day'
      order by p.linkedin_fetched_at desc limit 15`,
    [userId],
  );
  return Response.json({ ...(row as object), recentErrors, recentProfiles });
}
