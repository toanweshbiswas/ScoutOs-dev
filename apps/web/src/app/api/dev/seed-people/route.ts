import { db } from "@/lib/db";
import { devUser } from "@/lib/dev";
import { bustReadCache } from "@/lib/memo";
import { ensureLinkedInContact } from "@/lib/contacts";
import { rebuildContactProfile } from "@/lib/profiles";

// Dev only (mock LinkedIn): adds made-up people with locations, headlines, roles and skills, including a few
// look-alike names, so People, Duplicates, Map, groups and Ask have something to show. Safe to run twice.
const P: [string, string, string, string[]][] = [
  ["Riya Kapoor", "Bengaluru, Karnataka, India", "Partner @ Northwind Ventures | Early-stage fintech", ["Venture Capital", "Fintech", "Due Diligence"]],
  ["Riya Kapoor .", "Bengaluru, Karnataka, India", "Investor", ["Venture Capital"]],
  ["Arjun Mehta", "Mumbai, Maharashtra, India", "Founder & CEO @ Kitebird | B2B payments", ["Payments", "Fundraising", "Leadership"]],
  ["Arjun Kumar Mehta", "Mumbai, Maharashtra, India", "Founder, Kitebird", ["Payments"]],
  ["Neha Sharma", "Gurugram, Haryana, India", "Product Lead @ Globex | ex-Initech", ["Product Management", "Growth"]],
  ["Kabir Rao", "Hyderabad, Telangana, India", "Engineering Manager @ Lumen", ["Distributed Systems", "Go", "Kubernetes"]],
  ["Ananya Iyer", "Chennai, Tamil Nadu, India", "Head of Design @ Orbit", ["Product Design", "Design Systems"]],
  ["Vikram Singh", "New Delhi, Delhi, India", "Angel investor | 3x founder", ["Angel Investing", "Startups", "Mentoring"]],
  ["Vikram Singh Singh", "Delhi, India", "3x founder", ["Startups"]],
  ["Meera Nair", "Kochi, Kerala, India", "Co-founder @ Saltwater Foods | Cooking & community", ["Cooking", "Community Building", "Food & Beverage"]],
  ["Rohan Gupta", "Pune, Maharashtra, India", "Data Scientist @ Acme", ["Machine Learning", "Python", "AI"]],
  ["Ishita Bose", "Kolkata, West Bengal, India", "Program Manager @ Hope Foundation (non-profit)", ["Non-profit", "Program Management", "Fundraising"]],
  ["Sanjay Verma", "Jaipur, Rajasthan, India", "Founder @ Desert Labs", ["Hardware", "Manufacturing"]],
  ["Tara Joshi", "Ahmedabad, Gujarat, India", "CFO @ Brightline", ["Finance", "M&A"]],
  ["Aditya Rao", "Bengaluru, Karnataka, India", "Staff Engineer @ Northwind | AI infrastructure", ["AI", "Machine Learning", "Rust"]],
  ["Pooja Reddy", "Bengaluru, Karnataka, India", "VP Marketing @ Kitebird", ["Brand Management", "Digital Marketing"]],
  ["Karan Malhotra", "Noida, Uttar Pradesh, India", "Founder @ Fieldwork | Agritech", ["Agritech", "Operations"]],
  ["Sara Thomas", "San Francisco Bay Area", "Partner @ Redwood Capital | Fintech & AI", ["Venture Capital", "Fintech", "AI"]],
  ["Daniel Park", "San Francisco, California, United States", "Founder @ Ledgerly (YC W25) | Fintech", ["Fintech", "Payments", "Startups"]],
  ["Emma Laurent", "Paris, Île-de-France, France", "Head of Partnerships @ Mistral Labs | Speaks French, English", ["French", "Partnerships"]],
  ["Lucas Moreau", "Paris, France", "Chef & founder, Maison Lucas", ["Cooking", "Hospitality"]],
  ["Oliver Bennett", "London, England, United Kingdom", "Principal @ Thames Ventures", ["Venture Capital", "SaaS"]],
  ["Hannah Weber", "Berlin, Germany", "CTO @ Kiezpay | Fintech", ["Fintech", "Engineering Leadership"]],
  ["Wei Chen", "Singapore", "Founder @ Straits Pay | Payments in SEA", ["Payments", "Fintech", "Southeast Asia"]],
  ["Aisha Khan", "Dubai, United Arab Emirates", "Director @ Gulf Growth Fund", ["Private Equity", "Fundraising"]],
  ["James Carter", "New York, New York, United States", "MD @ Hudson Partners", ["Investment Banking", "M&A"]],
  ["Mia Rossi", "Milan, Lombardy, Italy", "Design Director @ Studio Alba", ["Product Design", "Branding"]],
  ["Kenji Sato", "Tokyo, Japan", "Product Manager @ Sakura Mobile", ["Product Management", "Mobile"]],
  ["Liam O'Brien", "Dublin, County Dublin, Ireland", "Engineering Lead @ Clover", ["Distributed Systems", "Java"]],
  ["Zoe Martin", "Sydney, New South Wales, Australia", "Founder @ Reefline | Climate", ["Climate Tech", "Fundraising"]],
  ["Nikhil Jain", "Bengaluru, Karnataka, India", "Founder @ Ledgerbox | Fintech for SMBs", ["Fintech", "Lending", "Startups"]],
  ["Nikhil Jain", "Bengaluru, India", "Founder, Ledgerbox", ["Fintech"]],
  ["Farah Siddiqui", "Lucknow, Uttar Pradesh, India", "Teacher & volunteer @ Read India (NGO)", ["Education", "Non-profit"]],
  ["Gaurav Patel", "Toronto, Ontario, Canada", "Senior PM @ Maple Health", ["Product Management", "Healthcare"]],
  ["Ritu Agarwal", "Chandigarh, India", "Founder @ Spoonful | Home cooking classes", ["Cooking", "Education"]],
  ["Unplaced Person", "Remote", "Advisor", ["Advising"]],
];

const slug = (n: string, i: number) => `${n.toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "")}-seed${i}`;

export async function POST() {
  const userId = await devUser({ mockOnly: true });
  if (userId instanceof Response) return userId;
  const d = await db();
  let n = 0;
  for (const [i, [name, location, headline, skills]] of P.entries()) {
    const s = slug(name, i);
    await d.tx(async (t) => {
      const { contactId, lookupId } = await ensureLinkedInContact(t, userId, s, null, "linkedin_ext");
      const [first, ...rest] = name.split(" ");
      const fields: Record<string, unknown> = {
        first_name: first,
        last_name: rest.join(" ") || null,
        headline,
        location,
        experience: [{ company: headline.split("@")[1]?.split("|")[0]?.trim() || "Independent", role: headline.split("@")[0].trim(), start_date: "2022-01", end_date: null, description: null }],
        education: [],
        skills,
      };
      for (const [f, v] of Object.entries(fields)) {
        await t.query(
          `insert into lookup_enrichment (user_id, lookup_id, field_name, value, source, priority, fetched_at)
           values ($1,$2,$3,$4::jsonb,'linkedin_ext',100, now())
           on conflict (lookup_id, field_name, source, composite_key) do update set value = excluded.value, fetched_at = now()`,
          [userId, lookupId, f, JSON.stringify(v)],
        );
      }
      await rebuildContactProfile(t, userId, contactId, { linkedinFetched: true, linkedinPartial: false });
    });
    n++;
  }
  bustReadCache();
  return Response.json({ seeded: n });
}
