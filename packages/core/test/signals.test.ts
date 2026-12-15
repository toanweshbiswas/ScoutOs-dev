import { test } from "node:test";
import assert from "node:assert/strict";
import { betweenRoles, classifyChanges, diffWords, isFounderSignal, looksLikeFounder } from "../src/index.ts";

const job = (company: string, role: string, start: string, end: string | null) => ({ company, role, start_date: start, end_date: end, description: null });

test("diffWords marks removed and added words", () => {
  const parts = diffWords("Co-founder & CTO @ Kitebird", "Co-founder & CEO @ Kitebird");
  assert.deepEqual(parts.filter((p) => p.t !== "same").map((p) => [p.t, p.s.trim()]), [["del", "CTO"], ["ins", "CEO"]]);
  assert.equal(parts.filter((p) => p.t !== "del").map((p) => p.s).join(""), "Co-founder & CEO @ Kitebird");
});

test("classifyChanges: job change, promotion, left, headline-only, noise", () => {
  const ended = { field_name: "experience", kind: "changed" as const, old_value: job("Swiggy", "Senior PM", "2022-04", null), new_value: job("Swiggy", "Senior PM", "2022-04", "2026-09") };
  const startedElsewhere = { field_name: "experience", kind: "added" as const, old_value: null, new_value: job("Zepto", "Group PM", "2026-10", null) };
  const startedSame = { field_name: "experience", kind: "added" as const, old_value: null, new_value: job("Swiggy", "Director", "2026-10", null) };
  const head = { field_name: "headline", kind: "changed" as const, old_value: "PM @ Swiggy", new_value: "Exploring what's next" };

  assert.equal(classifyChanges([ended, startedElsewhere])?.type, "job");
  assert.equal(classifyChanges([ended, startedSame])?.type, "promo");
  const left = classifyChanges([ended, head])!;
  assert.equal(left.type, "left");
  assert.equal(left.headline?.now, "Exploring what's next");
  // Leaving a job + "exploring what's next" is a job seeker, not a founder.
  assert.equal(isFounderSignal(left), false);
  assert.equal(classifyChanges([head])?.type, "headline");
  assert.equal(classifyChanges([{ field_name: "bio", kind: "changed", old_value: "a", new_value: "b" }]), null);
  assert.equal(isFounderSignal(classifyChanges([{ ...head, new_value: "Senior PM @ Swiggy" }])!), false);
  // Becoming a founder is a signal; already being one isn't.
  assert.equal(isFounderSignal(classifyChanges([{ ...head, old_value: "PM @ Swiggy", new_value: "Co-founder @ Newco" }])!), true);
  assert.equal(isFounderSignal(classifyChanges([{ ...head, old_value: "Founder @ Kitebird", new_value: "Founder & CEO @ Kitebird" }])!), false);
  assert.equal(looksLikeFounder("Founder at Lumen"), true);
  assert.equal(looksLikeFounder("Building something new | ex-Lumen"), true);
  // False positives that must NOT be founders: staff in a founder's office, and employees at stealth startups.
  assert.equal(looksLikeFounder("Founder's Office - Startup Consultant | Growth & Strategy"), false);
  assert.equal(looksLikeFounder("Head of Artificial Intelligence at Stealth Startup"), false);
  assert.equal(looksLikeFounder("Full Stack Engineer at Stealth Startup"), false);
  assert.equal(looksLikeFounder("Data Analyst | Business Analytics"), false);
  assert.equal(looksLikeFounder("AI Automation Intern at OyeLabs | AI/ML Enthusiast"), false);
  // Plural "founders" names other people (audience), not the person's own role — must NOT match.
  assert.equal(looksLikeFounder("Chief of Staff | Building alongside founders"), false);
  assert.equal(looksLikeFounder("Investor | backing founders | ex-McKinsey"), false);
  assert.equal(looksLikeFounder("Founder's Office @ X | Driving GTM alongside Founders"), false);
  assert.equal(looksLikeFounder("Building the future of aviation | Investor in great ideas"), false);
  // Real founders / stealth builders that must stay (singular "Founder" is their own role).
  assert.equal(looksLikeFounder("Founder, Venture Garage - Working alongside founders"), true);
  assert.equal(looksLikeFounder("Co-Founder & MD, Priquant Ventures | Investor"), true);
  assert.equal(looksLikeFounder("Building in Stealth | IIT Bombay"), true);
  assert.equal(looksLikeFounder("Stealth"), true);
});

test("betweenRoles: every role ended and no new venture in the headline", () => {
  const work = [job("Acme", "PM", "2022-01", "2026-08"), job("Beta", "Analyst", "2019-06", "2021-12")];
  assert.deepEqual(betweenRoles(work, "Product Manager"), { company: "Acme", role: "PM", end: "2026-08", onBreak: false });
  // A stale headline that still names the old job doesn't hide it: the profile's roles are what count.
  assert.ok(betweenRoles(work, "PM at Acme"));
});

test("betweenRoles: not when a role is current, the headline says stealth or founder, or there's no history", () => {
  assert.equal(betweenRoles([job("Acme", "PM", "2022-01", "2026-08"), job("New Co", "VP", "2026-09", null)], "VP"), null);
  assert.equal(betweenRoles([job("Acme", "PM", "2022-01", "2026-08")], "Building something new | stealth"), null);
  assert.equal(betweenRoles([job("Acme", "PM", "2022-01", "2026-08")], "Co-founder, working on fintech"), null);
  assert.equal(betweenRoles([job("Acme", "PM", "2022-01", "2026-08")], "Open to opportunities"), null);
  assert.equal(betweenRoles([], "Anything"), null);
  assert.equal(betweenRoles(null, null), null);
});

test("betweenRoles: a career break isn't a job", () => {
  const onBreak = [job("Career Break", "Career transition", "2026-09", null), job("Acme", "PM", "2022-01", "2026-08")];
  assert.deepEqual(betweenRoles(onBreak, "PM"), { company: "Acme", role: "PM", end: "2026-08", onBreak: true });
  const pastBreak = [job("Acme", "PM", "2023-01", "2026-08"), job("Career Break", "Health and well-being", "2022-01", "2022-12")];
  assert.equal(betweenRoles(pastBreak, "PM")?.company, "Acme");
  assert.equal(betweenRoles([job("Career Break", "Travel", "2026-01", null)], ""), null); // no job to have left
  assert.equal(betweenRoles([job("BreakOut", "Cofounder", "2024-01", null)], "Building"), null);
});
