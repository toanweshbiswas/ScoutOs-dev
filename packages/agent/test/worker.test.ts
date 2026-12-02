import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_VOYAGER } from "@mesh/core";
import { STORAGE_KEYS, pair, tick, type Deps } from "../src/worker.ts";

const TOKEN = "mx_test_token_aaaaaaaaaaaaaaaaaaaa";

// A fake app + LinkedIn behind one fetch. `voyager` decides LinkedIn's answer per call.
function harness(opts: { cookies?: Record<string, string>; voyager?: (url: string) => number; jobs?: number }) {
  const mem = new Map<string, unknown>();
  const posted: { path: string; body: unknown }[] = [];
  const sentHeaders: Record<string, string>[] = [];
  let jobs = opts.jobs ?? 1;
  const deps: Deps = {
    store: { get: async (k) => mem.get(k) as never, set: async (k, v) => void (v === undefined ? mem.delete(k) : mem.set(k, v)) },
    cookie: async (n) => opts.cookies?.[n],
    now: () => Date.now(),
    sleep: async () => {},
    fetch: (async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://www.linkedin.com")) {
        sentHeaders.push(init?.headers as Record<string, string>);
        const status = opts.voyager?.(url) ?? 200;
        return new Response(status === 200 ? JSON.stringify({ included: [] }) : null, { status });
      }
      const path = new URL(url).pathname;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      posted.push({ path, body });
      if (path === "/api/ext/config") return Response.json({ ...DEFAULT_VOYAGER, base: "https://www.linkedin.com", requireSession: true });
      if (path === "/api/ext/jobs/lease") {
        return Response.json(jobs-- > 0 ? { work: { kind: "profile", id: "j1", slug: "jane" }, waitMs: 0 } : { work: null, waitMs: 60000, reason: "idle" });
      }
      return Response.json({ ok: true });
    }) as typeof fetch,
  };
  return { deps, mem, posted, sentHeaders };
}

test("unpaired does nothing", async () => {
  const h = harness({});
  assert.deepEqual(await tick(h.deps), { state: "unpaired" });
  assert.equal(h.posted.length, 0);
});

test("no li_at cookie reports needs_auth and leases nothing", async () => {
  const h = harness({});
  await pair(h.deps, { apiBase: "http://localhost:3200", token: TOKEN });
  assert.deepEqual(await tick(h.deps), { state: "needs_auth" });
  assert.deepEqual(h.posted.map((p) => p.path), ["/api/ext/config", "/api/ext/status"]);
  assert.deepEqual(h.posted[1].body, { state: "needs_auth" });
});

test("sends csrf-token from JSESSIONID; never sends cookies to the app", async () => {
  const h = harness({ cookies: { li_at: "secret-session", JSESSIONID: '"ajax:123"' }, voyager: () => 404 });
  await pair(h.deps, { apiBase: "http://localhost:3200", token: TOKEN });
  await tick(h.deps);
  assert.equal(h.sentHeaders[0]["csrf-token"], "ajax:123");
  const toApp = JSON.stringify(h.posted);
  assert.ok(!toApp.includes("secret-session") && !toApp.includes("ajax:123"));
  assert.deepEqual(h.posted.at(-2)?.body, { reason: "not_found", detail: "no LinkedIn profile for this handle" });
});

test("401 marks this session as logged out until the cookie changes", async () => {
  const h = harness({ cookies: { li_at: "old-session" }, voyager: () => 401, jobs: 5 });
  await pair(h.deps, { apiBase: "http://localhost:3200", token: TOKEN });
  assert.deepEqual(await tick(h.deps), { state: "needs_auth" });
  assert.equal(h.posted.filter((p) => p.path.endsWith("/fail")).length, 1, "stops after the first 401");
  assert.ok(h.mem.get(STORAGE_KEYS.loggedOutSession));

  // Same cookie on the next tick: still needs auth, no LinkedIn calls.
  const calls = h.sentHeaders.length;
  assert.deepEqual(await tick(h.deps), { state: "needs_auth" });
  assert.equal(h.sentHeaders.length, calls);
});

test("capture mode uploads raw responses, including error bodies", async () => {
  const h = harness({ cookies: { li_at: "s", JSESSIONID: "j" }, voyager: () => 403 });
  // Same fake app, but config says capture.
  const base = h.deps.fetch;
  h.deps.fetch = (async (input: string, init?: RequestInit) =>
    String(input).endsWith("/api/ext/config")
      ? Response.json({ ...DEFAULT_VOYAGER, base: "https://www.linkedin.com", requireSession: true, capture: true })
      : base(input, init)) as typeof fetch;
  await pair(h.deps, { apiBase: "http://localhost:3200", token: TOKEN });
  await tick(h.deps);
  const cap = h.posted.find((p) => p.path === "/api/ext/capture")?.body as { kind: string; label: string; responses: { status: number; path: string }[] };
  assert.equal(cap.kind, "profile");
  assert.equal(cap.label, "jane");
  assert.equal(cap.responses[0].status, 403);
  assert.match(cap.responses[0].path, /identity\/dash\/profiles/);
});

test("connections work: fetches total + page and uploads the parsed page", async () => {
  const h = harness({ cookies: { li_at: "s", JSESSIONID: "j" } });
  let leased = false;
  const base = h.deps.fetch;
  h.deps.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/ext/jobs/lease")) {
      const work = leased ? null : { kind: "connections", start: 0 };
      leased = true;
      return Response.json({ work, waitMs: 60000, reason: "idle" });
    }
    if (url.includes("connectionsSummary")) return Response.json({ data: { numConnections: 1 } });
    if (url.includes("/relationships/dash/connections")) {
      return Response.json({
        data: { "*elements": ["urn:li:fsd_connection:A"] },
        included: [
          { $type: "com.linkedin.voyager.dash.relationships.Connection", entityUrn: "urn:li:fsd_connection:A", createdAt: 1760000000000, "*connectedMemberResolutionResult": "urn:li:fsd_profile:A" },
          { $type: "com.linkedin.voyager.dash.identity.profile.Profile", entityUrn: "urn:li:fsd_profile:A", publicIdentifier: "asha", firstName: "Asha" },
        ],
      });
    }
    if (url.endsWith("/api/ext/connections")) {
      h.posted.push({ path: "/api/ext/connections", body: JSON.parse(String(init?.body)) });
      return Response.json({ created: 1, done: true });
    }
    return base(input, init);
  }) as typeof fetch;
  await pair(h.deps, { apiBase: "http://localhost:3200", token: TOKEN });
  const out = await tick(h.deps);
  assert.deepEqual(out, { state: "ok", processed: 1, nextInMs: 60000, reason: "idle" });
  const page = h.posted.find((p) => p.path === "/api/ext/connections")?.body as { total: number; records: { username: string }[]; last_page: boolean };
  assert.equal(page.total, 1);
  assert.deepEqual(page.records.map((r) => r.username), ["asha"]);
  assert.equal(page.last_page, true);
});

test("a light re-check makes two profile requests and says so in the result", async () => {
  const h = harness({ cookies: { li_at: "s", JSESSIONID: "j" } });
  const linkedIn: string[] = [];
  let leased = false;
  const base = h.deps.fetch;
  h.deps.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/ext/jobs/lease")) {
      const work = leased ? null : { kind: "profile", id: "j1", slug: "jane", light: true };
      leased = true;
      return Response.json({ work, waitMs: work ? 0 : 60000, reason: "idle" });
    }
    if (url.includes("/identity/dash/profiles") || url.includes("/voyager/api/graphql")) {
      linkedIn.push(url.includes("/identity/dash/profiles") ? "profile" : (/sectionType:(\w+)/.exec(url)?.[1] ?? "about"));
      return Response.json({
        included: [{ $type: "com.linkedin.voyager.dash.identity.profile.Profile", entityUrn: "urn:li:fsd_profile:A", publicIdentifier: "jane", firstName: "Jane" }],
      });
    }
    return base(input, init);
  }) as typeof fetch;
  await pair(h.deps, { apiBase: "http://localhost:3200", token: TOKEN });
  await tick(h.deps);
  assert.deepEqual(linkedIn, ["profile", "experience"]);
  const result = h.posted.find((p) => p.path === "/api/ext/jobs/j1/result")?.body as { light?: boolean; partial_sections: Record<string, boolean> };
  assert.equal(result.light, true);
  assert.deepEqual(result.partial_sections, { about: true, experience: false, education: true });
});

test("pairing rejects junk", async () => {
  const h = harness({});
  await assert.rejects(pair(h.deps, { apiBase: "javascript:alert(1)", token: TOKEN }));
  await assert.rejects(pair(h.deps, { apiBase: "http://localhost:3200", token: "nope" }));
});

test("renews the token when the app says it's close to expiry, and keeps using the new one", async () => {
  const h = harness({ cookies: { li_at: "s", JSESSIONID: "j" }, jobs: 0 });
  const auth: string[] = [];
  const base = h.deps.fetch;
  h.deps.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    auth.push(`${new URL(url).pathname} ${(init?.headers as Record<string, string>)?.authorization ?? ""}`);
    if (url.endsWith("/api/ext/status")) return Response.json({ ok: true, renew: true, tokenExpiresAt: "2026-10-20T00:00:00Z" });
    if (url.endsWith("/api/ext/token/rotate")) return Response.json({ token: "mx_renewed_token_bbbbbbbbbbbbbbbbbbbb", expiresAt: "2026-11-18T00:00:00.000Z" });
    return base(input, init);
  }) as typeof fetch;
  await pair(h.deps, { apiBase: "http://localhost:3200", token: TOKEN, deviceId: "11111111-2222-3333-4444-555555555555", expiresAt: "2026-10-20T00:00:00Z" });
  await tick(h.deps);
  const stored = h.mem.get(STORAGE_KEYS.pairing) as { token: string; expiresAt: string; deviceId: string };
  assert.equal(stored.token, "mx_renewed_token_bbbbbbbbbbbbbbbbbbbb");
  assert.equal(stored.expiresAt, "2026-11-18T00:00:00.000Z");
  assert.equal(stored.deviceId, "11111111-2222-3333-4444-555555555555");
  const lease = auth.find((a) => a.startsWith("/api/ext/jobs/lease"));
  assert.match(lease ?? "", /mx_renewed_token/, "requests after renewal use the new token");
});

test("a revoked or expired token (401) unpairs, so the next app visit pairs it again", async () => {
  const h = harness({});
  h.deps.fetch = (async () => new Response(null, { status: 401 })) as typeof fetch;
  await pair(h.deps, { apiBase: "http://localhost:3200", token: TOKEN });
  assert.deepEqual(await tick(h.deps), { state: "unpaired" });
  assert.equal(h.mem.get(STORAGE_KEYS.pairing), undefined);
});

test("reports who is signed in, and stops when the app says it's the wrong LinkedIn account", async () => {
  const h = harness({ cookies: { li_at: "s", JSESSIONID: "j" }, jobs: 3 });
  const base = h.deps.fetch;
  let leased = 0;
  h.deps.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/voyager/api/me")) {
      return Response.json({ data: { plainId: 5, "*miniProfile": "urn:li:fs_miniProfile:X" }, included: [{ entityUrn: "urn:li:fs_miniProfile:X", firstName: "Other", lastName: "Person", publicIdentifier: "other-person" }] });
    }
    if (url.endsWith("/api/ext/status")) {
      h.posted.push({ path: "/api/ext/status", body: JSON.parse(String(init?.body)) });
      return Response.json({ ok: true, wrongAccount: { signedInAs: "Other Person (@other-person)", expected: "Anwesh (@anwesh)" } });
    }
    if (url.endsWith("/api/ext/jobs/lease")) leased++;
    return base(input, init);
  }) as typeof fetch;
  await pair(h.deps, { apiBase: "http://localhost:3200", token: TOKEN });
  const out = await tick(h.deps);
  assert.deepEqual(out, { state: "wrong_account", signedInAs: "Other Person (@other-person)", expected: "Anwesh (@anwesh)" });
  assert.deepEqual((h.posted.find((p) => p.path === "/api/ext/status")?.body as { me: unknown }).me, { memberId: "5", slug: "other-person", name: "Other Person" });
  assert.equal(leased, 0, "no work is leased for the wrong account");
});

test("LinkedIn's 'CSRF check failed' is retried as an error, never paused as a rate limit", async () => {
  const h = harness({ cookies: { li_at: "s" }, jobs: 1 });
  const base = h.deps.fetch;
  h.deps.fetch = (async (input: string, init?: RequestInit) =>
    String(input).startsWith("https://www.linkedin.com")
      ? new Response("CSRF check failed.", { status: 403 })
      : base(input, init)) as typeof fetch;
  await pair(h.deps, { apiBase: "http://localhost:3200", token: TOKEN });
  await tick(h.deps);
  const fail = h.posted.find((p) => p.path.endsWith("/fail"))?.body as { reason: string };
  assert.equal(fail.reason, "error");
});
