import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyChanges, diffWords, isFounderSignal, looksLikeFounder } from "../src/index.ts";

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
  assert.equal(isFounderSignal(left), true);
  assert.equal(classifyChanges([head])?.type, "headline");
  assert.equal(classifyChanges([{ field_name: "bio", kind: "changed", old_value: "a", new_value: "b" }]), null);
  assert.equal(isFounderSignal(classifyChanges([{ ...head, new_value: "Senior PM @ Swiggy" }])!), false);
  // Becoming a founder is a signal; already being one isn't.
  assert.equal(isFounderSignal(classifyChanges([{ ...head, old_value: "PM @ Swiggy", new_value: "Co-founder @ Newco" }])!), true);
  assert.equal(isFounderSignal(classifyChanges([{ ...head, old_value: "Founder @ Kitebird", new_value: "Founder & CEO @ Kitebird" }])!), false);
  assert.equal(looksLikeFounder("Founder at Lumen"), false);
  assert.equal(looksLikeFounder("Building something new | ex-Lumen"), true);
});
