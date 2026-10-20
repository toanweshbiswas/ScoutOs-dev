import { db } from "@/lib/db";
import { devUser } from "@/lib/dev";

// Dev only (mock LinkedIn): writes believable change history for the signed-in user's mock contacts so
// the Home feed has something to show. Real signals come from re-checking profiles over days.
const job = (company: string, role: string, start: string, end: string | null) => ({ company, role, start_date: start, end_date: end, description: null });

export async function POST() {
  const userId = await devUser({ mockOnly: true });
  if (userId instanceof Response) return userId;
  const d = await db();
  const people = await d.query<{ id: string }>("select id from contacts where user_id = $1 order by created_at limit 8", [userId]);
  const H = 3600_000;
  const plans: { hoursAgo: number; rows: [string, string, unknown, unknown, boolean][] }[] = [
    { hoursAgo: 2, rows: [["headline", "changed", "Product @ Lumen | Payments infra | ex-Orbit", "Building something new in B2B payments | ex-Lumen, ex-Orbit", false]] },
    { hoursAgo: 5, rows: [
      ["experience", "changed", job("Northwind", "Senior Product Manager", "2022-04", null), job("Northwind", "Senior Product Manager", "2022-04", "2026-09"), true],
      ["experience", "added", null, job("Globex", "Group Product Manager", "2026-10", null), true],
    ] },
    { hoursAgo: 26, rows: [
      ["experience", "changed", job("Initech", "VP Engineering", "2021-06", null), job("Initech", "VP Engineering", "2021-06", "2026-09"), true],
      ["headline", "changed", "VP Engineering @ Initech | Distributed systems", "Exploring what's next | Distributed systems | ex-Initech", false],
    ] },
    { hoursAgo: 50, rows: [
      ["experience", "changed", job("Acme", "Associate", "2023-07", null), job("Acme", "Associate", "2023-07", "2026-09"), true],
      ["experience", "added", null, job("Acme", "Vice President", "2026-10", null), true],
    ] },
    { hoursAgo: 75, rows: [["headline", "changed", "Co-founder & CTO @ Kitebird", "Co-founder & CEO @ Kitebird | Hiring engineers", false]] },
  ];
  let n = 0;
  for (const [i, plan] of plans.entries()) {
    const c = people[i];
    if (!c) break;
    for (const [field, kind, oldV, newV, notable] of plan.rows) {
      await d.query(
        `insert into enrichment_changelog (user_id, contact_id, field_name, source, composite_key, old_value, new_value, kind, is_notable, created_at)
         values ($1, $2, $3, 'linkedin_ext', '', $4::jsonb, $5::jsonb, $6, $7, now() - ($8 || ' milliseconds')::interval)`,
        [userId, c.id, field, JSON.stringify(oldV), JSON.stringify(newV), kind, notable, String(plan.hoursAgo * H)],
      );
    }
    n++;
  }
  return Response.json({ seeded: n });
}
