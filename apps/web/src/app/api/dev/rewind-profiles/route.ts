import { db } from "@/lib/db";
import { devUser } from "@/lib/dev";

// Dev only (mock LinkedIn). Makes a few fetched profiles look as if they were last fetched a month ago,
// when the person still worked at their previous job, and stars them. The next scheduled re-check then
// sees the mock's current data as a real change: a job change plus a headline change in the feed.
export async function POST() {
  const userId = await devUser({ mockOnly: true });
  if (userId instanceof Response) return userId;
  const d = await db();
  const people = await d.query<{ contact_id: string; lookup_id: string }>(
    `select p.contact_id, cl.lookup_id from contact_profiles p
       join contact_lookups cl on cl.contact_id = p.contact_id
       join lookups l on l.id = cl.lookup_id and l.type = 'linkedin'
      where p.user_id = $1 and p.linkedin_fetched_at is not null
      order by p.linkedin_fetched_at limit 3`,
    [userId],
  );
  // What the mock fixture returns today, minus the current Example Ventures role, with Acme still current.
  const before = [
    { company: "Acme Payments", role: "Head of Product", start_date: "2019-01", end_date: null, description: null },
    { company: "Acme Payments", role: "Product Manager", start_date: "2017-01", end_date: "2018-12", description: null },
  ];
  for (const p of people) {
    await d.query(
      `update lookup_enrichment set value = $2::jsonb where lookup_id = $1 and source = 'linkedin_ext' and field_name = 'experience'`,
      [p.lookup_id, JSON.stringify(before)],
    );
    await d.query(
      `update lookup_enrichment set value = $2::jsonb where lookup_id = $1 and source = 'linkedin_ext' and field_name = 'headline'`,
      [p.lookup_id, JSON.stringify("Head of Product at Acme Payments | Payments | ex-Orbit")],
    );
    await d.query("update contact_profiles set linkedin_fetched_at = now() - interval '30 days' where contact_id = $1", [p.contact_id]);
    await d.query("update contacts set starred_at = now() where id = $1", [p.contact_id]);
  }
  await d.query("update linkedin_accounts set last_recheck_plan_at = null where user_id = $1", [userId]);
  return Response.json({ rewound: people.length });
}
