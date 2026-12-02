import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_VOYAGER,
  buildProfile,
  diffField,
  fetchProfile,
  linkedInFields,
  linkedInSlug,
  parseDateRange,
  voyagerPath,
  type VoyagerConfig,
  type VoyagerFetcher,
} from "../src/index.ts";

const fx = (n: string) => JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), "utf8"));
const cfg: VoyagerConfig = { ...DEFAULT_VOYAGER, base: "https://www.linkedin.com", requireSession: true, capture: false };

test("linkedInSlug", () => {
  assert.equal(linkedInSlug("https://www.linkedin.com/in/Jane-Doe-Demo/?utm=x"), "jane-doe-demo");
  assert.equal(linkedInSlug("linkedin.com/in/j%C3%B6rg-1"), "jörg-1");
  assert.equal(linkedInSlug("jane-doe-demo"), "jane-doe-demo");
  assert.equal(linkedInSlug("https://www.linkedin.com/company/acme"), undefined);
  assert.equal(linkedInSlug("not a handle"), undefined);
});

test("voyagerPath keeps rest.li tuples literal", () => {
  const p = voyagerPath(cfg, "experience", "jane-doe-demo", "urn:li:fsd_profile:ACoAAJaneDemo");
  assert.match(p, /variables=\(profileUrn:urn%3Ali%3Afsd_profile%3AACoAAJaneDemo,sectionType:experience,locale:en_US\)/);
  assert.match(voyagerPath(cfg, "profile", "jane-doe-demo"), /memberIdentity=jane-doe-demo&decorationId=com\.linkedin/);
});

test("parseDateRange", () => {
  assert.deepEqual(parseDateRange("Mar 2022 - Present · 2 yrs 8 mos"), { start: "2022-03", end: null });
  assert.deepEqual(parseDateRange("Jan 2019 – Feb 2022 · 3 yrs"), { start: "2019-01", end: "2022-02" });
  assert.deepEqual(parseDateRange("2012 - 2016"), { start: "2012", end: "2016" });
  assert.deepEqual(parseDateRange(null), { start: null, end: null });
});

const fixtureFetcher = (overrides: Record<string, number> = {}): { fetch: VoyagerFetcher; calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    fetch: async (path) => {
      const name = path.includes("/identity/dash/profiles")
        ? "profile"
        : path.includes("sectionType:experience")
          ? "experience"
          : path.includes("sectionType:education")
            ? "education"
            : "about";
      calls.push(name);
      const status = overrides[name] ?? 200;
      return { status, body: status === 200 ? fx(name) : undefined };
    },
  };
};
const noSleep = async () => {};

test("fetchProfile: full profile fetches top card, experience and education (no About)", async () => {
  const f = fixtureFetcher();
  const r = await fetchProfile(f.fetch, cfg, "jane-doe-demo", noSleep);
  assert.deepEqual(f.calls, ["profile", "experience", "education"]);
  assert.equal(r.kind, "completed");
  if (r.kind !== "completed") return;
  const p = r.profile;
  assert.equal(r.partial, false);
  assert.equal(p.member_id, "48151623");
  assert.equal(p.location, "Bengaluru, Karnataka, India");
  assert.equal(p.country, "IN");
  assert.equal(p.avatar_url, "https://media.licdn.com/dms/image/v2/demo/profile-displayphoto-shrink_400_400/0/demo.jpg");
  assert.equal(p.bio ?? null, null, "About/bio is no longer fetched");
  assert.equal("bio" in linkedInFields(p), false, "bio must not be written when About isn't fetched");
  assert.deepEqual(p.experience, [
    { company: "Example Ventures", role: "Partner", start_date: "2022-03", end_date: null, description: "Leads seed investments in fintech." },
    { company: "Acme Payments", role: "Head of Product", start_date: "2019-01", end_date: "2022-02", description: null },
    { company: "Acme Payments", role: "Product Manager", start_date: "2017-01", end_date: "2018-12", description: null },
  ]);
  assert.equal(p.education[0].school, "Indian Institute of Technology Madras");
  assert.equal(p.education[0].degree, "B.Tech, Computer Science");
});

test("fetchProfile: a failing section makes it partial, not failed", async () => {
  const r = await fetchProfile(fixtureFetcher({ education: 500 }).fetch, cfg, "jane-doe-demo", noSleep);
  assert.equal(r.kind, "completed");
  if (r.kind === "completed") {
    assert.equal(r.partial, true);
    assert.deepEqual(r.profile.partial_sections, { experience: false, education: true });
    assert.equal("education" in linkedInFields(r.profile), false, "partial sections must not overwrite stored data");
  }
});

test("fetchProfile: a light re-check asks for the top card and experience only", async () => {
  const f = fixtureFetcher();
  const r = await fetchProfile(f.fetch, cfg, "jane-doe-demo", noSleep, { light: true });
  assert.deepEqual(f.calls, ["profile", "experience"]);
  assert.equal(r.kind, "completed");
  if (r.kind !== "completed") return;
  assert.equal(r.partial, false, "skipped sections don't make a light re-check partial");
  assert.equal(r.profile.light, true);
  assert.equal(r.profile.experience[0].company, "Example Ventures");
  assert.deepEqual(r.profile.partial_sections, { experience: false, education: true });
  const fields = linkedInFields(r.profile);
  assert.equal("bio" in fields || "education" in fields, false, "skipped sections must not overwrite stored data");
  assert.equal("experience" in fields && "headline" in fields, true);

  // Experience failing is still partial, and a throttle still stops the queue.
  const failed = await fetchProfile(fixtureFetcher({ experience: 500 }).fetch, cfg, "jane-doe-demo", noSleep, { light: true });
  assert.equal(failed.kind === "completed" && failed.partial, true);
  const limited = await fetchProfile(fixtureFetcher({ experience: 429 }).fetch, cfg, "jane-doe-demo", noSleep, { light: true });
  assert.deepEqual(limited.kind === "failed" && limited.reason, "rate_limited");
});

test("fetchProfile: 401 means logged out; 429 means rate limited", async () => {
  const a = await fetchProfile(fixtureFetcher({ experience: 401 }).fetch, cfg, "jane-doe-demo", noSleep);
  assert.deepEqual(a.kind === "failed" && a.reason, "logged_out");
  const b = await fetchProfile(fixtureFetcher({ profile: 429 }).fetch, cfg, "jane-doe-demo", noSleep);
  assert.deepEqual(b.kind === "failed" && b.reason, "rate_limited");
  const c = await fetchProfile(fixtureFetcher({ profile: 404 }).fetch, cfg, "jane-doe-demo", noSleep);
  assert.deepEqual(c.kind === "failed" && c.reason, "not_found");
});

test("buildProfile: priority, recency tie-break, overrides, sources", () => {
  const p = buildProfile(
    [
      { field_name: "headline", value: "PM at Acme", source: "linkedin_csv", priority: 40, fetched_at: "2026-01-02" },
      { field_name: "headline", value: "Partner at Example", source: "linkedin_ext", priority: 90, fetched_at: "2026-01-01" },
      { field_name: "first_name", value: "Jane", source: "linkedin_ext", priority: 90, fetched_at: "2026-01-01" },
      { field_name: "last_name", value: "Doe", source: "linkedin_ext", priority: 90, fetched_at: "2026-01-01" },
      { field_name: "location", value: "Old", source: "linkedin_ext", priority: 90, fetched_at: "2026-01-01" },
      { field_name: "location", value: "New", source: "linkedin_ext", priority: 90, fetched_at: "2026-02-01" },
      {
        field_name: "experience",
        value: [
          { company: "Acme", role: "PM", start_date: "2017-01", end_date: "2018-12", description: null },
          { company: "Example", role: "Partner", start_date: "2022-03", end_date: null, description: null },
        ],
        source: "linkedin_ext",
        priority: 90,
        fetched_at: "2026-01-01",
      },
    ],
    [{ field_name: "last_name", value: "Doe-Smith" }],
  );
  assert.equal(p.headline, "Partner at Example");
  assert.equal(p.location, "New");
  assert.equal(p.display_name, "Jane Doe-Smith");
  assert.equal(p.current_company, "Example");
  assert.equal(p.work_history[0].company, "Example");
  assert.deepEqual(p.field_sources, {
    first_name: "linkedin_ext",
    last_name: "manual",
    experience: "linkedin_ext",
    headline: "linkedin_ext",
    location: "linkedin_ext",
  });
});

test("diffField: new current job and leaving a job are notable; first import is silent", () => {
  const old = [{ company: "Acme", role: "PM", start_date: "2017-01", end_date: null, description: null }];
  const now = [
    { company: "Acme", role: "PM", start_date: "2017-01", end_date: "2022-02", description: null },
    { company: "Example", role: "Partner", start_date: "2022-03", end_date: null, description: null },
  ];
  const changes = diffField("experience", old, now);
  assert.deepEqual(
    changes.map((c) => [c.kind, c.composite_key, c.is_notable]),
    [
      ["changed", "acme|pm", true],
      ["added", "example|partner", true],
    ],
  );
  assert.deepEqual(diffField("experience", undefined, now), []);
  // jsonb hands values back with keys reordered; that alone is not a change.
  const reordered = now.map((w) => ({ end_date: w.end_date, role: w.role, description: w.description, start_date: w.start_date, company: w.company }));
  assert.deepEqual(diffField("experience", reordered, now), []);
  assert.deepEqual(diffField("headline", "A", "A"), []);
  assert.equal(diffField("headline", "A", "B")[0].kind, "changed");
});

test("LinkedIn's fuse throttle and 403 stop the queue instead of saving empty sections", async () => {
  const fuse = { data: { data: { identityDashProfileComponentsBySectionType: null }, errors: [{ message: "Fuse limit was reached. Dropping experience section type for memberId: 1", extensions: { status: 400 } }] } };
  const throttled = await fetchProfile(async (p) => {
    if (p.includes("sectionType:experience")) return { status: 200, body: fuse };
    return fixtureFetcher().fetch(p);
  }, cfg, "jane-doe-demo", noSleep);
  assert.deepEqual(throttled.kind === "failed" && throttled.reason, "rate_limited");

  // A 403 on the profile while the session still answers is about that one profile (see the test below).
  const forbidden = await fetchProfile(fixtureFetcher({ profile: 403 }).fetch, cfg, "jane-doe-demo", noSleep);
  assert.deepEqual(forbidden.kind === "failed" && forbidden.reason, "not_found");

  // Any other GraphQL error makes that section partial, so stored data isn't replaced with nothing.
  const other = { data: { errors: [{ message: "Something else", extensions: { status: 500 } }] } };
  const partial = await fetchProfile(async (p) => (p.includes("sectionType:education") ? { status: 200, body: other } : fixtureFetcher().fetch(p)), cfg, "jane-doe-demo", noSleep);
  assert.ok(partial.kind === "completed" && partial.profile.partial_sections.education && !partial.profile.partial_sections.experience);
});

test("a 403 on one profile while your session works marks that profile unavailable instead of pausing", async () => {
  const calls: string[] = [];
  const fetcher = (meStatus: number) => async (p: string) => {
    calls.push(p.includes("/voyager/api/me") ? "me" : "profile");
    if (p.includes("/voyager/api/me")) return { status: meStatus, body: meStatus === 200 ? {} : undefined };
    return { status: 403, body: undefined };
  };
  const one = await fetchProfile(fetcher(200), cfg, "yash", noSleep);
  assert.deepEqual(one.kind === "failed" && one.reason, "not_found");
  assert.deepEqual(calls, ["profile", "me"]);
  const all = await fetchProfile(fetcher(403), cfg, "yash", noSleep);
  assert.deepEqual(all.kind === "failed" && all.reason, "rate_limited", "if your own session is refused too, it's a real slow-down");
});
