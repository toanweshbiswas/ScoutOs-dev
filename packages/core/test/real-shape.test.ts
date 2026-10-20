import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_VOYAGER, fetchProfile, parseAbout, parseEducation, parseExperience, parseTopCard } from "../src/index.ts";

// Regression tests against the structure LinkedIn actually returned (values redacted).
const fx = (n: string) => JSON.parse(readFileSync(new URL(`../fixtures/real-shape-2026-10/${n}.json`, import.meta.url), "utf8"));

test("real top card: name, headline, location, ids; no photo in this decoration", () => {
  const p = parseTopCard(fx("profile"), "real-shape-demo");
  assert.equal(p.username, "real-shape-demo");
  assert.equal(p.member_id, "900004");
  assert.equal(p.profile_urn, "urn:li:fsd_profile:FAKE0001");
  assert.match(p.first_name ?? "", /^x+$/);
  assert.match(p.headline ?? "", /^x+$/);
  assert.match(p.location ?? "", /^x+$/);
  assert.equal(p.avatar_url, null);
});

test("real experience: two current roles with month dates, company from the subtitle", () => {
  const items = parseExperience(fx("experience"));
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((w) => [w.start_date, w.end_date]), [["2024-01", null], ["2020-01", null]]);
  assert.deepEqual(items.map((w) => w.company.length), [12, 15]);
  assert.ok(items.every((w) => w.role && /^x+$/.test(w.role)));
});

test("real empty sections: About and Education null states parse to nothing", () => {
  assert.equal(parseAbout(fx("about")), null);
  assert.deepEqual(parseEducation(fx("education")), []);
});

test("real shapes through fetchProfile: complete, not partial", async () => {
  const cfg = { ...DEFAULT_VOYAGER, base: "https://www.linkedin.com", requireSession: true, capture: false };
  const r = await fetchProfile(async (path) => {
    const n = path.includes("/identity/dash/profiles") ? "profile"
      : path.includes("sectionType:experience") ? "experience"
      : path.includes("sectionType:education") ? "education" : "about";
    return { status: 200, body: fx(n) };
  }, cfg, "real-shape-demo", async () => {});
  assert.equal(r.kind, "completed");
  if (r.kind === "completed") {
    assert.equal(r.partial, false);
    assert.equal(r.profile.experience.length, 2);
  }
});

const full = (n: string) => JSON.parse(readFileSync(new URL(`../fixtures/real-shape-2026-10-full/${n}.json`, import.meta.url), "utf8"));

test("real full profile: 15 roles with LinkedIn's dates, 7 schools, About, photo, location", () => {
  const top = parseTopCard(full("profile"), "real-shape-demo");
  assert.ok(top.avatar_url?.startsWith("https://"));
  assert.ok(top.location);
  assert.ok(parseAbout(full("about")));

  const exp = parseExperience(full("experience"));
  assert.deepEqual(exp.map((w) => [w.start_date, w.end_date]), [
    ["2014-03", null], ["2025-03", null], ["2021-03", "2025-02"], ["2026-02", null], ["2020-11", null],
    ["2021-10", null], ["2014-07", null], ["2020-08", null], ["2018-10", "2020-03"], ["2017-11", "2018-09"],
    ["2018-01", "2018-08"], ["2012-08", "2018-03"], ["2011-04", "2011-08"], ["2010-05", "2010-08"], ["2007-08", "2008-02"],
  ]);
  assert.ok(exp.every((w) => w.role && w.company));
  assert.ok(exp.every((w) => !w.description?.startsWith("Skills:")), "a Skills: line is not a description");

  const edu = parseEducation(full("education"));
  assert.equal(edu.length, 7);
  assert.ok(edu.every((e) => e.school && e.degree && e.start_date));
});
