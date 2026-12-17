import { app, session, type Session } from "electron";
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
        this.running = null;
        this.onChange();
      }
    })();
    return this.running;
  }

  async pair(p: Pairing) {
    await pair(this.deps, p);
    this.onChange();
    void this.run();
  }

  async unpair() {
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
