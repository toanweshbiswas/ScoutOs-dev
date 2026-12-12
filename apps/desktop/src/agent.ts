import { app, session, type Session } from "electron";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { STORAGE_KEYS, pair, tick, type Deps, type Pairing, type TickOutcome } from "@mesh/agent";

// The LinkedIn side of the Mac app, like Mesh's sidecar: a dedicated, persistent browser session that
// holds the user's LinkedIn login on this Mac, and the shared sync agent running against it.

export const LINKEDIN_PARTITION = "persist:linkedin";
const LINKEDIN = "https://www.linkedin.com";

// LinkedIn sees an ordinary desktop Chrome, not "Electron/…".
export const CHROME_UA = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;

export function linkedInSession(): Session {
  const s = session.fromPartition(LINKEDIN_PARTITION);
  s.setUserAgent(CHROME_UA);
  return s;
}

// Small JSON file in the app's data folder, written atomically.
class FileStore {
  private data: Record<string, unknown>;
  private file = path.join(app.getPath("userData"), "agent-state.json");
  constructor() {
    try {
      this.data = JSON.parse(readFileSync(this.file, "utf8"));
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

export class Agent {
  readonly store = new FileStore();
  private running: Promise<TickOutcome> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private li = linkedInSession();
  onChange: () => void = () => {};

  private deps: Deps = {
    store: this.store,
    cookie: (name) => this.cookie(name),
    // LinkedIn requests go through the LinkedIn session (its cookies); app requests are plain fetches.
    fetch: ((input: string | URL | Request, init?: RequestInit) =>
      String(input).startsWith(LINKEDIN) ? this.li.fetch(String(input), init as never) : fetch(input, init)) as typeof fetch,
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: (...a) => console.log("[agent]", ...a),
  };

  private async readCookie(name: string) {
    return (await this.li.cookies.get({ url: LINKEDIN, name }))[0]?.value;
  }

  // The whole cookie set a browser would send to www.linkedin.com — li_at, JSESSIONID, and the device cookies
  // (bcookie, bscookie, lidc, …) that mark this as a known browser. The VM replays these so its requests look
  // like the same device instead of an unrecognized client.
  private async readJar(): Promise<Record<string, string>> {
    const jar: Record<string, string> = {};
    for (const c of await this.li.cookies.get({ url: LINKEDIN })) if (c.value) jar[c.name] = c.value;
    return jar;
  }

  // LinkedIn's JSESSIONID (its anti-forgery token) is a session-only cookie, so it's gone after the app
  // restarts while the login cookie (li_at) survives. Without it every request fails LinkedIn's CSRF check.
  // Loading the feed once, like a browser does on start-up, makes LinkedIn issue a new one.
  private async cookie(name: "li_at" | "JSESSIONID") {
    const value = await this.readCookie(name);
    if (value || name !== "JSESSIONID" || !(await this.readCookie("li_at"))) return value;
    try {
      const r = await this.li.fetch(`${LINKEDIN}/feed/`, { headers: { accept: "text/html" }, credentials: "include" } as never);
      await r.arrayBuffer();
    } catch (e) {
      console.warn("[agent] couldn't refresh LinkedIn's session token:", e instanceof Error ? e.message : e);
    }
    return this.readCookie(name);
  }

  start() {
    void this.run();
    this.timer = setInterval(() => void this.run(), 60_000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  // One run at a time, like the extension's service worker.
  run(): Promise<TickOutcome> {
    this.running ??= (async () => {
      try {
        return await tick(this.deps);
      } finally {
        void this.syncCookieToServer(); // keep the VM's cookie replica fresh (no-op when unchanged or off)
        this.running = null;
        this.onChange();
      }
    })();
    return this.running;
  }

  // The VM can only sync while this Mac is offline if it has this Mac's LinkedIn cookie. We upload it (encrypted
  // at rest server-side) whenever it changes, and wipe it when logged out — so the VM never uses a dead session.
  // The Mac stays the source of truth; this is only a replica for failover.
  private async syncCookieToServer() {
    const p = await this.store.get<Pairing>(STORAGE_KEYS.pairing);
    if (!p?.token || !p.apiBase) return;
    const liAt = await this.readCookie("li_at"); // raw read; don't trigger the JSESSIONID refresh here
    const last = await this.store.get<string>("cookieUploadHash");
    if (!liAt) {
      if (last !== "cleared") await this.clearRemoteCookie();
      return;
    }
    const jsessionid = await this.cookie("JSESSIONID"); // refreshes JSESSIONID if the app just restarted
    const jar = await this.readJar(); // read after the refresh so the fresh JSESSIONID is in the jar
    // "v2|" forces a one-time re-upload on upgrade (so existing installs ship the jar even if li_at is unchanged);
    // bcookie is the stable device id, so a device change re-uploads while noisy cookies (lidc, …) don't.
    const hash = createHash("sha256").update(`v2|${liAt}|${jsessionid ?? ""}|${jar.bcookie ?? ""}`).digest("hex");
    if (last === hash) return; // unchanged since the last upload
    try {
      const r = await fetch(`${p.apiBase}/api/ext/cookie`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${p.token}` },
        body: JSON.stringify({ li_at: liAt, jsessionid: jsessionid ?? null, jar }),
      });
      if (r.ok) await this.store.set("cookieUploadHash", hash);
    } catch (e) {
      console.warn("[agent] cookie upload failed:", e instanceof Error ? e.message : e);
    }
  }

  private async clearRemoteCookie() {
    const p = await this.store.get<Pairing>(STORAGE_KEYS.pairing);
    if (p?.token && p.apiBase) {
      try {
        await fetch(`${p.apiBase}/api/ext/cookie`, { method: "DELETE", headers: { authorization: `Bearer ${p.token}` } });
      } catch {}
    }
    await this.store.set("cookieUploadHash", "cleared");
  }

  async pair(p: Pairing) {
    await pair(this.deps, p);
    this.onChange();
    void this.run();
  }

  async unpair() {
    await this.clearRemoteCookie(); // while we still have the token: stop the VM from syncing this account
    await this.store.set(STORAGE_KEYS.pairing, undefined);
    this.onChange();
  }

  async hasLinkedInSession() {
    return Boolean(await this.deps.cookie("li_at"));
  }

  // After logging in again, forget the "this session was logged out" verdict and get going.
  async linkedInLoggedIn() {
    await this.store.set(STORAGE_KEYS.loggedOutSession, undefined);
    this.onChange();
    void this.run();
  }

  async signOutOfLinkedIn() {
    await this.li.clearStorageData();
    await this.clearRemoteCookie(); // the session is gone; the VM must stop using the stale replica
    this.onChange();
  }

  async state() {
    const p = await this.store.get<Pairing>(STORAGE_KEYS.pairing);
    return {
      paired: Boolean(p),
      deviceId: p?.deviceId ?? null,
      apiBase: p?.apiBase ?? null,
      tokenExpiresAt: p?.expiresAt ?? null,
      linkedInSession: await this.hasLinkedInSession(),
      lastTick: (await this.store.get<TickOutcome & { at: number }>(STORAGE_KEYS.lastTick)) ?? null,
    };
  }
}
