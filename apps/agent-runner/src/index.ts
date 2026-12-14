import { createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { ProxyAgent, fetch as undiciFetch, type Dispatcher } from "undici";
import { STORAGE_KEYS, pair, tick, type Deps, type Pairing } from "@mesh/agent";

// SapienOs VM sync runner.
// Runs the SAME sync agent as the Mac app, but server-side on the VM — ONLY for users whose Mac is offline.
// The Mac (home IP) is always preferred; the VM uses the datacenter IP, so the server paces it slower and stands
// it down on any LinkedIn flag. Nothing here bypasses the server's safety limits: the VM is just another paired
// device ("kind=vm") pulling the same lease endpoint, so the Mac and the VM share one per-user daily cap.

const env = process.env;
const num = (v: string | undefined, def: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
};

const DATABASE_URL = env.DATABASE_URL;
const COOKIE_KEY = env.LINKEDIN_COOKIE_KEY;
const API_BASE = (env.VM_RUNNER_API_BASE || env.APP_BASE_URL || "http://127.0.0.1:3200").replace(/\/+$/, "");
const OFFLINE_MINUTES = num(env.VM_OFFLINE_MINUTES, 5);
const POLL_MS = num(env.VM_RUNNER_POLL_MS, 30_000);
const CONCURRENCY = num(env.VM_RUNNER_CONCURRENCY, 2);
const STATE_DIR = env.VM_RUNNER_STATE_DIR || path.join(homedir(), ".scoutos-vm");
// Per-user outbound proxy config (JSON file, read live). See loadProxyMap below.
const PROXY_CONFIG = env.VM_PROXY_CONFIG || path.join(STATE_DIR, "proxies.json");
// Kill switch, ON by default. The admin panel writes app_settings.vm_sync_enabled (runtime, no redeploy); if that
// row is unset, fall back to the VM_SYNC_ENABLED env var, which also defaults ON. Set the row (or env) to 0/false
// to make the VM sync nobody.
async function vmEnabled(): Promise<boolean> {
  try {
    const [row] = await sql<{ value: unknown }[]>`select value from app_settings where key = 'vm_sync_enabled'`;
    if (row && row.value !== null && row.value !== undefined) {
      return row.value === true || row.value === "true" || row.value === 1 || row.value === "1";
    }
  } catch {
    /* app_settings unreachable: fall through to env */
  }
  return env.VM_SYNC_ENABLED !== "0" && env.VM_SYNC_ENABLED?.toLowerCase() !== "false";
}

if (!DATABASE_URL) {
  console.error("[vm-runner] DATABASE_URL is required");
  process.exit(1);
}
if (!COOKIE_KEY) {
  console.error("[vm-runner] LINKEDIN_COOKIE_KEY is required");
  process.exit(1);
}

const sql = postgres(DATABASE_URL, { max: 4, prepare: false });
const LINKEDIN = "https://www.linkedin.com";
// The account normally signs in from a Mac; present the same so the device looks consistent with its history.
// (The Mac app sends Chrome/<electron chrome> via the Electron session; plain Node has none, so this is fixed.)
const CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const sha256hex = (s: string) => createHash("sha256").update(s).digest("hex");

// Per-user outbound proxy, so a user's LinkedIn traffic egresses from an IP in their own city/ISP instead of the
// VM's datacenter IP (the thing LinkedIn rejects on sight). The config is a JSON file read live and mtime-cached —
// no redeploy, and instantly reversible: remove a user's entry and the VM goes straight back to the datacenter IP
// for them. Only LinkedIn requests are proxied; the runner's own API calls (localhost) always go direct.
// Shape: { "default"?: "http://user:pass@host:port", "users"?: { "<userId>": "http://user:pass@host:port" } }
// A bare { "<userId>": "url" } map is accepted too. Credentials stay on this box (same trust boundary as the
// cookie key in .env.local), never go in the database, and are never logged — only the proxy host is.
type ProxyMap = { default?: string | null; users: Record<string, string> };
let proxyMapCache: { mtimeMs: number; map: ProxyMap } | null = null;
const proxyAgents = new Map<string, ProxyAgent>();
const proxyLogged = new Set<string>();

function loadProxyMap(): ProxyMap {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(PROXY_CONFIG).mtimeMs;
  } catch {
    if (proxyMapCache) console.log("[vm-runner] proxy config removed; no proxies");
    proxyMapCache = null; // no file: no proxies (datacenter IP)
    return { users: {} };
  }
  if (proxyMapCache && proxyMapCache.mtimeMs === mtimeMs) return proxyMapCache.map;
  try {
    const raw = JSON.parse(readFileSync(PROXY_CONFIG, "utf8"));
    const map: ProxyMap =
      raw && typeof raw === "object" && (raw.users || "default" in raw)
        ? { default: raw.default ?? null, users: (raw.users ?? {}) as Record<string, string> }
        : { users: (raw ?? {}) as Record<string, string> }; // bare { userId: url } map
    proxyMapCache = { mtimeMs, map };
    console.log(`[vm-runner] proxy config loaded: ${Object.keys(map.users).length} user(s)${map.default ? " + default" : ""}`);
    return map;
  } catch (e) {
    console.warn("[vm-runner] proxy config unreadable, ignoring:", e instanceof Error ? e.message : e);
    return proxyMapCache?.map ?? { users: {} };
  }
}

function proxyUrlFor(userId: string): string | null {
  const map = loadProxyMap();
  return map.users[userId] ?? map.default ?? null;
}

// One pooled ProxyAgent per distinct proxy URL (reused across ticks).
function proxyAgentFor(url: string): ProxyAgent {
  let agent = proxyAgents.get(url);
  if (!agent) {
    agent = new ProxyAgent(url);
    proxyAgents.set(url, agent);
  }
  return agent;
}

// Must match apps/web/src/lib/session-crypto.ts exactly: key = sha256(LINKEDIN_COOKIE_KEY); blob = iv(12)|tag(16)|ct.
function decryptCookie(blob: Buffer): string {
  const key = createHash("sha256").update(COOKIE_KEY!).digest();
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const data = blob.subarray(28);
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString("utf8");
}

// Per-user persistent KV (same contract as the Mac app's FileStore) so the worker keeps its pairing, rotated
// token and lastTick across runner restarts.
class FileStore {
  private data: Record<string, unknown>;
  constructor(private file: string) {
    try {
      this.data = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      this.data = {};
    }
  }
  async get<T>(key: string) {
    return this.data[key] as T | undefined;
  }
  async set(key: string, value: unknown) {
    if (value === undefined) delete this.data[key];
    else this.data[key] = value;
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

// A dedicated 'vm' device + token for this user (revokes older vm devices first). The server treats kind='vm'
// specially in flag-routing; the token authenticates the runner's ext-API calls as this user's device.
async function mintVmDevice(userId: string): Promise<Pairing> {
  const token = `mx_${randomBytes(24).toString("base64url")}`;
  await sql`update extension_devices set revoked_at = now() where user_id = ${userId} and kind = 'vm' and revoked_at is null`;
  const [row] = await sql<{ id: string; expires_at: Date }[]>`
    insert into extension_devices (user_id, token_hash, label, kind, expires_at)
    values (${userId}, ${sha256hex(token)}, 'vm-runner', 'vm', now() + interval '365 days')
    returning id, expires_at`;
  return { apiBase: API_BASE, token, deviceId: row.id, expiresAt: row.expires_at.toISOString() };
}

// Users the VM may sync right now: a cookie is stored, the account isn't paused/needs_auth, the VM isn't stood
// down, and the Mac is offline (no non-vm device and no desktop web session seen within OFFLINE_MINUTES).
async function eligibleUsers(): Promise<string[]> {
  const mins = String(OFFLINE_MINUTES);
  const rows = await sql<{ user_id: string }[]>`
    select la.user_id from linkedin_accounts la
      join linkedin_sessions s on s.user_id = la.user_id
     where la.status <> 'needs_auth' and la.user_paused = false
       and (la.paused_until is null or la.paused_until <= now())
       and (la.vm_stood_down_until is null or la.vm_stood_down_until <= now())
       and not exists (select 1 from extension_devices d
                        where d.user_id = la.user_id and d.revoked_at is null and d.kind <> 'vm'
                          and d.last_seen_at > now() - ((${mins} || ' minutes')::interval))
       and not exists (select 1 from user_sessions us
                        where us.user_id = la.user_id and us.client = 'desktop' and us.revoked_at is null
                          and us.last_seen_at > now() - ((${mins} || ' minutes')::interval))
     limit 1000`;
  return rows.map((r) => r.user_id);
}

type Cookie = { liAt: string; jsessionid: string | null; jar: Record<string, string> | null };

async function cookieFor(userId: string): Promise<Cookie | null> {
  const [row] = await sql<{ li_at_enc: Buffer; jsessionid_enc: Buffer | null; jar_enc: Buffer | null }[]>`
    select li_at_enc, jsessionid_enc, jar_enc from linkedin_sessions where user_id = ${userId}`;
  if (!row) return null;
  try {
    let jar: Record<string, string> | null = null;
    if (row.jar_enc) {
      const parsed = JSON.parse(decryptCookie(row.jar_enc));
      if (parsed && typeof parsed === "object") jar = parsed as Record<string, string>;
    }
    return { liAt: decryptCookie(row.li_at_enc), jsessionid: row.jsessionid_enc ? decryptCookie(row.jsessionid_enc) : null, jar };
  } catch (e) {
    console.warn("[vm-runner] cookie decrypt failed for", userId.slice(0, 8), e instanceof Error ? e.message : e);
    return null;
  }
}

// The cookie header the VM sends to LinkedIn. Prefer the Mac's full jar (all device cookies) when it was uploaded;
// otherwise fall back to just li_at + JSESSIONID (older Mac app). Guarantee li_at/JSESSIONID are present and current.
function cookieHeader(cookie: Cookie): string {
  const jar: Record<string, string> = { ...(cookie.jar ?? {}) };
  jar.li_at = cookie.liAt;
  if (cookie.jsessionid) jar.JSESSIONID = cookie.jsessionid;
  else delete jar.JSESSIONID;
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function depsFor(userId: string, cookie: Cookie): Deps {
  const store = new FileStore(path.join(STATE_DIR, `${userId}.json`));
  const cookieStr = cookieHeader(cookie);
  // If this user has a proxy configured, route their LinkedIn traffic through it (home-city/ISP IP) instead of the
  // VM's datacenter IP. Pooled per URL; logged once per user+host (host only, never credentials).
  const proxyUrl = proxyUrlFor(userId);
  const dispatcher: Dispatcher | null = proxyUrl ? proxyAgentFor(proxyUrl) : null;
  if (proxyUrl) {
    let host = "?";
    try {
      host = new URL(proxyUrl).host;
    } catch {
      /* keep "?" */
    }
    const k = `${userId}|${host}`;
    if (!proxyLogged.has(k)) {
      proxyLogged.add(k);
      console.log(`[vm:${userId.slice(0, 8)}] routing LinkedIn via proxy ${host}`);
    }
  }
  // LinkedIn requests carry this user's full cookie jar + a browser UA so the VM presents the same known device,
  // and go through the proxy when configured; app requests are plain, direct fetches. VOYAGER_HEADERS and
  // csrf-token are set by the shared worker and preserved here.
  const fetchImpl = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    if (String(input).startsWith(LINKEDIN)) {
      const headers = new Headers(init?.headers);
      headers.set("cookie", cookieStr);
      if (!headers.has("user-agent")) headers.set("user-agent", CHROME_UA);
      if (!headers.has("accept-language")) headers.set("accept-language", "en-US,en;q=0.9");
      const liInit = { ...init, headers } as RequestInit & { dispatcher?: Dispatcher };
      if (dispatcher) liInit.dispatcher = dispatcher;
      // Use undici's own fetch (not Node's global fetch) so the ProxyAgent — also from undici — is a
      // compatible dispatcher. On the VM's Node 22, the global fetch's internally-bundled undici rejects an
      // undici@8 ProxyAgent ("invalid onRequestStart method"), so the proxied request must go through
      // undici's matching fetch. undici's Response is the standard shape the worker already consumes.
      return undiciFetch(input as never, liInit as never) as unknown as ReturnType<typeof fetch>;
    }
    return fetch(input, init);
  }) as typeof fetch;
  return {
    store,
    cookie: async (name) => (name === "li_at" ? cookie.liAt : (cookie.jsessionid ?? undefined)),
    fetch: fetchImpl,
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: (...a) => console.log(`[vm:${userId.slice(0, 8)}]`, ...a),
  };
}

async function runUser(userId: string) {
  const cookie = await cookieFor(userId);
  if (!cookie) return;
  const deps = depsFor(userId, cookie);
  if (!(await deps.store.get(STORAGE_KEYS.pairing))) await pair(deps, await mintVmDevice(userId));
  const out = await tick(deps);
  if (out.state !== "ok") console.log(`[vm:${userId.slice(0, 8)}] ${out.state}`, "reason" in out ? out.reason : "");
}

async function pool<T>(items: T[], limit: number, fn: (x: T) => Promise<void>) {
  const q = [...items];
  const worker = async () => {
    for (let x: T | undefined; (x = q.shift()) !== undefined; ) {
      try {
        await fn(x);
      } catch (e) {
        console.warn("[vm-runner] user failed:", e instanceof Error ? e.message : e);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, q.length) || 1 }, worker));
}

async function loop() {
  mkdirSync(STATE_DIR, { recursive: true });
  console.log(`[vm-runner] started. api=${API_BASE} offline>${OFFLINE_MINUTES}m poll=${POLL_MS}ms concurrency=${CONCURRENCY} (enable via app_settings or VM_SYNC_ENABLED)`);
  for (;;) {
    try {
      if (await vmEnabled()) {
        const users = await eligibleUsers();
        if (users.length) {
          console.log(`[vm-runner] ${users.length} user(s) eligible`);
          await pool(users, CONCURRENCY, runUser);
        }
      }
    } catch (e) {
      console.warn("[vm-runner] poll failed:", e instanceof Error ? e.message : e);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

loop().catch((e) => {
  console.error("[vm-runner] fatal:", e);
  process.exit(1);
});
