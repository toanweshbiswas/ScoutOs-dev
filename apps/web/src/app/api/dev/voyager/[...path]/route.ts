import { readFile } from "node:fs/promises";
import path from "node:path";
import { mockVoyager } from "@/lib/env";

// Dev-only stand-in for www.linkedin.com/voyager/api, serving packages/core/fixtures.
// Handles logged-out-demo, rate-limit-demo and missing-demo answer 401, 429 and 404 to exercise the error paths.
const FIXTURES = path.resolve(process.cwd(), "../../packages/core/fixtures");
const STATUS_BY_SLUG: Record<string, number> = { "logged-out-demo": 401, "rate-limit-demo": 429, "missing-demo": 404 };

// A synthetic connections list, newest first, in the Connection -> Profile shape.
const MOCK_CONNECTIONS = 95; // the newest three were connected in the last few days
const FIRST = ["Asha", "Vikram", "Meera", "Rohan", "Priya", "Kabir", "Ananya", "Dev", "Isha", "Arjun"];
const LAST = ["Rao", "Shah", "Iyer", "Mehta", "Kapoor", "Nair", "Bose", "Gill", "Das", "Sen"];
const COMPANY = ["Lumen", "Orbit", "Northwind", "Acme", "Globex", "Initech"];

function connectionsPage(start: number, count: number) {
  const included: object[] = [];
  const elements: string[] = [];
  for (let i = start; i < Math.min(start + count, MOCK_CONNECTIONS); i++) {
    const n = MOCK_CONNECTIONS - i; // newest first
    const urn = `urn:li:fsd_profile:ACoAAMock${String(n).padStart(4, "0")}`;
    const conn = `urn:li:fsd_connection:ACoAAMock${String(n).padStart(4, "0")}`;
    elements.push(conn);
    included.push(
      { $type: "com.linkedin.voyager.dash.relationships.Connection", entityUrn: conn, createdAt: n > MOCK_CONNECTIONS - 3 ? Date.now() - (MOCK_CONNECTIONS - n + 1) * 86_400_000 : Date.UTC(2026, 0, 1) + n * 86_400_000, connectedMember: urn, "*connectedMemberResolutionResult": urn },
      {
        $type: "com.linkedin.voyager.dash.identity.profile.Profile",
        entityUrn: urn,
        objectUrn: `urn:li:member:${7000000 + n}`,
        publicIdentifier: `mock-person-${n}`,
        firstName: FIRST[n % FIRST.length],
        lastName: LAST[(n * 7) % LAST.length],
        headline: `${n % 3 === 0 ? "Founder" : "Product"} at ${COMPANY[n % COMPANY.length]}`,
      },
    );
  }
  return { data: { "*elements": elements, paging: { start, count } }, included };
}

export async function GET(req: Request) {
  if (!mockVoyager()) return new Response(null, { status: 404 });
  const url = new URL(req.url);
  if (url.pathname.endsWith("/voyager/api/me")) {
    return Response.json({
      data: { plainId: 7000000, "*miniProfile": "urn:li:fs_miniProfile:ACoAAMockMe" },
      included: [{ $type: "com.linkedin.voyager.identity.shared.MiniProfile", entityUrn: "urn:li:fs_miniProfile:ACoAAMockMe", firstName: "Mock", lastName: "User", publicIdentifier: "mock-user" }],
    });
  }
  if (url.pathname.endsWith("/relationships/connectionsSummary")) return Response.json({ data: { numConnections: MOCK_CONNECTIONS } });
  if (url.pathname.endsWith("/relationships/dash/connections")) {
    const start = Number(url.searchParams.get("start") ?? 0);
    const count = Number(url.searchParams.get("count") ?? 40);
    return Response.json(connectionsPage(start, count));
  }
  const q = decodeURIComponent(url.search);
  const slug = /memberIdentity=([^&]+)/.exec(q)?.[1];
  if (slug && STATUS_BY_SLUG[slug]) return new Response(null, { status: STATUS_BY_SLUG[slug] });
  const name = url.pathname.endsWith("/identity/dash/profiles")
    ? "profile"
    : q.includes("sectionType:experience")
      ? "experience"
      : q.includes("sectionType:education")
        ? "education"
        : q.includes("voyagerIdentityDashProfileCards")
          ? "about"
          : null;
  if (!name) return new Response(null, { status: 404 });
  let body = await readFile(path.join(FIXTURES, `${name}.json`), "utf8");
  // Make the fixture answer for whichever handle was asked, so any test slug works.
  if (slug) body = body.replaceAll('"jane-doe-demo"', JSON.stringify(slug));
  // Mock connections keep the names they were imported with.
  const n = Number(/^mock-person-(\d+)$/.exec(slug ?? "")?.[1]);
  if (n && name === "profile") {
    body = body.replace('"firstName": "Jane"', `"firstName": ${JSON.stringify(FIRST[n % FIRST.length])}`).replace('"lastName": "Doe"', `"lastName": ${JSON.stringify(LAST[(n * 7) % LAST.length])}`);
  }
  return new Response(body, { headers: { "content-type": "application/json" } });
}
