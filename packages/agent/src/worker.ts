import {
  ME_PATH,
  VOYAGER_HEADERS,
  VoyagerConfig,
  parseMe,
  type Me,
  fetchConnectionsPage,
  fetchProfile,
  type JobFailReason,
  type VoyagerFetcher,
} from "@mesh/core";

// The sync agent: written against small interfaces so the same code runs in the Chrome extension's service worker,
// the Mac app's main process and Node tests. It plays the role of Mesh's local sidecar: talk to LinkedIn with the
// user's own session, send only parsed results to the app.

export interface Deps {
  store: {
    get<T>(key: string): Promise<T | undefined>;
    set(key: string, value: unknown): Promise<void>;
  };
  // chrome.cookies.get; returns undefined when the cookie isn't there.
  cookie(name: "li_at" | "JSESSIONID"): Promise<string | undefined>;
  fetch: typeof fetch;
  now(): number;
  sleep(ms: number): Promise<void>;
  log?(...a: unknown[]): void;
}

export interface Pairing {
  apiBase: string;
  token: string;
  deviceId?: string; // set by automatic pairing; lets the app tell whether we're paired to its account
  expiresAt?: string;
}

export type TickOutcome =
  | { state: "unpaired" }
  | { state: "needs_auth" }
  | { state: "wrong_account"; signedInAs: string; expected: string }
  | { state: "error"; detail: string }
  | { state: "ok"; processed: number; nextInMs: number; reason: string };

const K = { pairing: "pairing", loggedOutSession: "loggedOutSessionHash", lastTick: "lastTick", me: "linkedInMe" } as const;
const ME_TTL_MS = 6 * 60 * 60_000;
const TICK_BUDGET_MS = 45_000; // stay well inside an MV3 service-worker event's lifetime

export async function pair(deps: Deps, p: Pairing) {
  const url = new URL(p.apiBase);
  if (!/^https?:$/.test(url.protocol) || !/^mx_[A-Za-z0-9_-]{20,}$/.test(p.token)) throw new Error("invalid pairing");
  const deviceId = typeof p.deviceId === "string" && /^[0-9a-f-]{36}$/.test(p.deviceId) ? p.deviceId : undefined;
  const expiresAt = typeof p.expiresAt === "string" && !Number.isNaN(Date.parse(p.expiresAt)) ? p.expiresAt : undefined;
  await deps.store.set(K.pairing, { apiBase: url.origin, token: p.token, deviceId, expiresAt });
  await deps.store.set(K.loggedOutSession, undefined);
}

async function api<T>(deps: Deps, p: Pairing, path: string, body?: unknown): Promise<T> {
  const res = await deps.fetch(`${p.apiBase}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${p.token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) throw new Unpaired();
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

class Unpaired extends Error {}

async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// "connected" only if a LinkedIn session cookie exists and it isn't the one that just got a 401.
// The hash stays in extension storage; nothing about the cookie is sent to the app.
async function sessionState(deps: Deps, cfg: VoyagerConfig): Promise<"connected" | "needs_auth"> {
  if (!cfg.requireSession) return "connected";
  const liAt = await deps.cookie("li_at");
  if (!liAt) return "needs_auth";
  const bad = await deps.store.get<string>(K.loggedOutSession);
  return bad && bad === (await sha256(liAt)) ? "needs_auth" : "connected";
}

export interface Captured {
  path: string;
  status: number;
  body: unknown; // JSON, or the first 4 KB of text for non-JSON answers
}

function voyagerFetcher(deps: Deps, cfg: VoyagerConfig, captured?: Captured[]): VoyagerFetcher {
  return async (path) => {
    const headers: Record<string, string> = { ...VOYAGER_HEADERS };
    if (cfg.requireSession) {
      const jsession = await deps.cookie("JSESSIONID");
      if (jsession) headers["csrf-token"] = jsession.replace(/"/g, "");
    }
    const res = await deps.fetch(`${cfg.base}${path}`, { headers, credentials: "include", redirect: "manual" });
    // A redirect to the login page is how LinkedIn often says "logged out".
    let status = res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400) ? 401 : res.status;
    const text = res.type === "opaqueredirect" ? "" : await res.text();
    // "CSRF check failed" is a missing session token on our side, not LinkedIn slowing us down: report it
    // as a plain error (retried, no pause) instead of a 403.
    if (status === 403 && /csrf check failed/i.test(text)) status = 499;
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      captured?.push({ path, status: res.status, body: text.slice(0, 4096) });
      return { status: status >= 200 && status < 300 ? 502 : status, body: undefined };
    }
    captured?.push({ path, status: res.status, body });
    return { status, body: status >= 200 && status < 300 ? body : undefined };
  };
}

// light: the server asks for a light re-check (top card and experience only) of someone it already has in full.
type Work = { kind: "profile"; id: string; slug: string; light?: boolean } | { kind: "connections"; start: number };
// Who is signed in to LinkedIn on this device. Asked at most every 6 hours, or straight away when the
// session cookie changes (someone signed out and in as somebody else). One extra LinkedIn request.
async function whoAmI(deps: Deps, cfg: VoyagerConfig): Promise<Me | null> {
  const liAt = cfg.requireSession ? await deps.cookie("li_at") : "mock";
  const session = liAt ? await sha256(liAt) : null;
  const cached = await deps.store.get<{ me: Me; session: string | null; at: number }>(K.me);
  if (cached && cached.session === session && deps.now() - cached.at < ME_TTL_MS) return cached.me;
  const r = await voyagerFetcher(deps, cfg)(ME_PATH);
  if (r.status === 401) return null;
  const me = r.status >= 200 && r.status < 300 ? parseMe(r.body) : null;
  if (me) await deps.store.set(K.me, { me, session, at: deps.now() });
  return me;
}

interface Lease {
  work: Work | null;
  waitMs: number;
  reason?: string;
}

// Does one leased piece of work. Returns the failure reason when LinkedIn pushed back, so the tick can stop.
async function doWork(deps: Deps, p: Pairing, cfg: VoyagerConfig, work: Work): Promise<JobFailReason | null> {
  const captured: Captured[] | undefined = cfg.capture ? [] : undefined;
  const fetcher = voyagerFetcher(deps, cfg, captured);
  if (work.kind === "profile") {
    const r = await fetchProfile(fetcher, cfg, work.slug, deps.sleep, { light: work.light === true });
    if (captured) await api(deps, p, "/api/ext/capture", { kind: "profile", label: work.slug, result: r, responses: captured });
    if (r.kind === "completed") {
      await api(deps, p, `/api/ext/jobs/${work.id}/result`, r.profile);
      deps.log?.("refreshed", work.slug, work.light ? "(light)" : "", r.partial ? "(partial)" : "");
      return null;
    }
    await api(deps, p, `/api/ext/jobs/${work.id}/fail`, { reason: r.reason, detail: r.detail.slice(0, 500) });
    deps.log?.("failed", work.slug, r.reason);
    return r.reason;
  }
  const r = await fetchConnectionsPage(fetcher, cfg, work.start, deps.sleep);
  if (captured && work.start === 0) await api(deps, p, "/api/ext/capture", { kind: "connections", label: `page-${work.start}`, result: r, responses: captured });
  if (r.kind === "page") {
    const res = await api<{ created: number; done: boolean }>(deps, p, "/api/ext/connections", r.page);
    deps.log?.("connections page", work.start, `+${res.created}`, res.done ? "(done)" : "");
    return null;
  }
  await api(deps, p, "/api/ext/connections/fail", { reason: r.reason, detail: r.detail.slice(0, 500) });
  deps.log?.("connections failed", work.start, r.reason);
  return r.reason;
}

// One alarm tick: report session state, then work through leased work until the server says wait
// or the time budget runs out. The server decides spacing, caps, ordering and back-off.
export async function tick(deps: Deps): Promise<TickOutcome> {
  const p = await deps.store.get<Pairing>(K.pairing);
  if (!p) return save(deps, { state: "unpaired" });
  const started = deps.now();
  try {
    const cfg = VoyagerConfig.parse(await api(deps, p, "/api/ext/config"));
    const state = await sessionState(deps, cfg);
    const me = state === "connected" ? await whoAmI(deps, cfg) : null;
    const status = await api<{ renew?: boolean; tokenExpiresAt?: string; wrongAccount?: { signedInAs: string; expected: string } }>(
      deps,
      p,
      "/api/ext/status",
      { state, ...(me ? { me } : {}) },
    );
    if (status.renew) await renewToken(deps, p);
    if (state === "needs_auth") return save(deps, { state: "needs_auth" });
    // Signed in to LinkedIn as someone other than the account this workspace syncs: fetch nothing.
    if (status.wrongAccount) return save(deps, { state: "wrong_account", ...status.wrongAccount });

    let processed = 0;
    while (deps.now() - started < TICK_BUDGET_MS) {
      const lease = await api<Lease>(deps, p, "/api/ext/jobs/lease", {});
      if (!lease.work) {
        // Short waits (spacing) are slept through inside this tick; long ones wait for a later alarm.
        if (lease.reason === "spacing" && deps.now() - started + lease.waitMs < TICK_BUDGET_MS) {
          await deps.sleep(lease.waitMs + Math.floor(Math.random() * cfg.jitterMs));
          continue;
        }
        return save(deps, { state: "ok", processed, nextInMs: lease.waitMs, reason: lease.reason ?? "idle" });
      }
      const failure = await doWork(deps, p, cfg, lease.work);
      processed++;
      if (failure === "logged_out") {
        const liAt = await deps.cookie("li_at");
        if (liAt) await deps.store.set(K.loggedOutSession, await sha256(liAt));
        return save(deps, { state: "needs_auth" });
      }
      if (failure === "rate_limited") return save(deps, { state: "ok", processed, nextInMs: 60 * 60_000, reason: "rate_limited" });
    }
    return save(deps, { state: "ok", processed, nextInMs: 0, reason: "budget" });
  } catch (e) {
    if (e instanceof Unpaired) {
      await deps.store.set(K.pairing, undefined);
      return save(deps, { state: "unpaired" });
    }
    return save(deps, { state: "error", detail: e instanceof Error ? e.message : String(e) });
  }
}

// Swap the token for a fresh one before it expires. The server keeps the old one valid for a grace
// period, so if this reply is lost the next tick still works and simply renews again.
async function renewToken(deps: Deps, p: Pairing) {
  const r = await api<{ token: string; expiresAt: string }>(deps, p, "/api/ext/token/rotate", {});
  p.token = r.token;
  p.expiresAt = r.expiresAt;
  await deps.store.set(K.pairing, { ...p });
  deps.log?.("token renewed until", r.expiresAt);
}

async function save(deps: Deps, o: TickOutcome): Promise<TickOutcome> {
  await deps.store.set(K.lastTick, { ...o, at: deps.now() });
  return o;
}

export const STORAGE_KEYS = K;
