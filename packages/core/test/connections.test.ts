import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_VOYAGER, connectionsPath, fetchConnectionsPage, parseConnections, parseConnectionsTotal, type VoyagerConfig } from "../src/index.ts";

const fx = (n: string) => JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), "utf8"));
const cfg: VoyagerConfig = { ...DEFAULT_VOYAGER, base: "https://www.linkedin.com", requireSession: true, capture: false };

test("parseConnections: newest first, skips members without a public handle", () => {
  const r = parseConnections(fx("connections"));
  assert.deepEqual(r.map((c) => c.username), ["asha-rao-demo", "vikram-s-demo"]);
  assert.equal(r[0].member_id, "5550001");
  assert.equal(r[0].connected_at, new Date(1760000000000).toISOString());
  assert.equal(r[0].avatar_url, "https://media.licdn.com/dms/image/v2/c1/profile-displayphoto-shrink_100_100/0/c1.jpg");
  assert.equal(r[1].avatar_url, null);
});

test("parseConnectionsTotal finds numConnections", () => {
  assert.equal(parseConnectionsTotal(fx("connectionsSummary")), 3);
  assert.equal(parseConnectionsTotal({ data: {} }), null);
});

test("connectionsPath: recently added, paged", () => {
  assert.match(connectionsPath(cfg, 80), /q=search&sortType=RECENTLY_ADDED&start=80$/);
  assert.match(connectionsPath(cfg, 0), /ConnectionListWithProfile-16&count=40/);
});

test("fetchConnectionsPage: total on the first page, last_page from raw element count", async () => {
  const calls: string[] = [];
  const r = await fetchConnectionsPage(async (p) => {
    calls.push(p);
    return { status: 200, body: fx(p.includes("connectionsSummary") ? "connectionsSummary" : "connections") };
  }, cfg, 0, async () => {});
  assert.equal(calls.length, 2);
  assert.ok(r.kind === "page");
  if (r.kind === "page") {
    assert.equal(r.page.total, 3);
    assert.equal(r.page.records.length, 2);
    assert.equal(r.page.last_page, true); // 3 elements < page size 40
  }
  const later = await fetchConnectionsPage(async () => ({ status: 200, body: fx("connections") }), cfg, 40, async () => {});
  assert.ok(later.kind === "page" && later.page.total === null);
  const limited = await fetchConnectionsPage(async () => ({ status: 429, body: undefined }), cfg, 40, async () => {});
  assert.deepEqual(limited.kind === "failed" && limited.reason, "rate_limited");
});

test("parseMe: signed-in member from /voyager/api/me", async () => {
  const { parseMe } = await import("../src/index.ts");
  assert.deepEqual(parseMe(fx("me")), { memberId: "48151623", slug: "jane-doe-demo", name: "Jane Doe" });
  assert.equal(parseMe({ data: {} }), null);
});
