import { test } from "node:test";
import assert from "node:assert/strict";
import { detectInstitutes, hasEliteInstitute } from "../src/index.ts";

test("detects institutes named in a headline", () => {
  assert.deepEqual(detectInstitutes("Founder @ Kite | IIT Bombay '14"), ["IIT"]);
  assert.deepEqual(detectInstitutes("ex-NIT Durgapur, building in fintech"), ["NIT"]);
  assert.ok(detectInstitutes("MBA, IIM Ahmedabad").includes("IIM"));
  assert.ok(detectInstitutes("BITS Pilani | Product").includes("BITS Pilani"));
  assert.ok(detectInstitutes("ISB Hyderabad | GTM").includes("ISB"));
  assert.ok(detectInstitutes("MSc, London School of Economics").includes("LSE"));
  assert.ok(detectInstitutes("Partner | Harvard Business School").includes("Harvard Business School"));
  assert.ok(detectInstitutes("University of Oxford, DPhil").includes("Oxford"));
});

test("matches abbreviations and full names", () => {
  assert.ok(hasEliteInstitute("Alum, IIT-B and IIM-A"));
  assert.ok(hasEliteInstitute("Indian Institute of Technology Madras"));
  assert.ok(hasEliteInstitute(null, "Indian School of Business")); // from an education school name
});

test("does not false-trigger on ordinary words or company names", () => {
  assert.deepEqual(detectInstitutes("Head of Growth @ Nitro"), []); // 'Nitro' is not NIT
  assert.deepEqual(detectInstitutes("Building the best bits of fintech"), []); // 'bits' lowercased word, not BITS token
  assert.deepEqual(detectInstitutes("Visiting friends in Cambridge, MA"), []); // city, not 'university of cambridge'
  assert.deepEqual(detectInstitutes(""), []);
  assert.deepEqual(detectInstitutes(null, undefined), []);
});

test("collects institutes across headline and education", () => {
  const found = detectInstitutes("Founder | ex-Stripe", "National Institute of Technology, Trichy");
  assert.ok(found.includes("NIT"));
});
