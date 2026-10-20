import { STORAGE_KEYS, pair, tick, type Deps, type Pairing } from "@mesh/agent";

const deps: Deps = {
  store: {
    get: async <T,>(key: string) => (await chrome.storage.local.get(key))[key] as T | undefined,
    set: async (key, value) => {
      if (value === undefined) await chrome.storage.local.remove(key);
      else await chrome.storage.local.set({ [key]: value });
    },
  },
  cookie: async (name) => (await chrome.cookies.get({ url: "https://www.linkedin.com", name }))?.value,
  fetch: (...a) => fetch(...a),
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  log: (...a) => console.log("[mesh]", ...a),
};

// One worker at a time, even if an alarm and a "run now" arrive together.
let running: Promise<unknown> | null = null;
function run() {
  running ??= tick(deps).finally(() => {
    running = null;
    void updateBadge();
  });
  return running;
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create("tick", { periodInMinutes: 1 });
  // A new version may judge LinkedIn's answers differently (e.g. 403 is now a rate limit, not a logout),
  // so forget any "this session is logged out" verdict from the old one.
  void deps.store.set(STORAGE_KEYS.loggedOutSession, undefined);
});
chrome.runtime.onStartup.addListener(() => chrome.alarms.create("tick", { periodInMinutes: 1 }));
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "tick") void run();
});

// Logging back in to LinkedIn resumes work without waiting for the next alarm.
chrome.cookies.onChanged.addListener((c) => {
  if (!c.removed && c.cookie.name === "li_at" && c.cookie.domain.endsWith("linkedin.com")) void run();
});

type Msg =
  | { type: "pair"; token: string; apiBase: string; deviceId?: string; expiresAt?: string }
  | { type: "wake" }
  | { type: "state" }
  | { type: "unpair" };

// A badge on the toolbar icon when the extension needs attention (unpaired or LinkedIn logged out).
async function updateBadge() {
  const last = await deps.store.get<{ state: string }>(STORAGE_KEYS.lastTick);
  const paired = Boolean(await deps.store.get(STORAGE_KEYS.pairing));
  const needs = !paired || last?.state === "needs_auth" || last?.state === "unpaired" || last?.state === "wrong_account";
  await chrome.action.setBadgeText({ text: needs ? "!" : "" });
  if (needs) await chrome.action.setBadgeBackgroundColor({ color: "#b26b00" });
  await chrome.action.setTitle({ title: !paired
      ? "Mesh clone: open the app to connect"
      : last?.state === "wrong_account"
        ? "Mesh clone: Chrome is signed in to a different LinkedIn account"
        : needs
          ? "Mesh clone: log in to LinkedIn"
          : "Mesh clone: syncing" });
}

chrome.runtime.onMessage.addListener((msg: Msg, sender, reply) => {
  (async () => {
    switch (msg.type) {
      case "pair": {
        // From the content script (origin = the page it runs on) or from our own popup.
        const fromPage = sender.tab && sender.url ? new URL(sender.url).origin : null;
        await pair(deps, { token: msg.token, apiBase: fromPage ?? msg.apiBase, deviceId: msg.deviceId, expiresAt: msg.expiresAt });
        void updateBadge();
        void run();
        return { ok: true };
      }
      case "wake":
        return run();
      case "unpair":
        await deps.store.set(STORAGE_KEYS.pairing, undefined);
        void updateBadge();
        return { ok: true };
      case "state": {
        const p = await deps.store.get<Pairing>(STORAGE_KEYS.pairing);
        return {
          paired: Boolean(p),
          deviceId: p?.deviceId ?? null,
          apiBase: p?.apiBase ?? null,
          tokenExpiresAt: p?.expiresAt ?? null,
          lastTick: await deps.store.get(STORAGE_KEYS.lastTick),
          linkedInSession: Boolean(await deps.cookie("li_at")),
        };
      }
    }
  })().then(reply, (e) => reply({ ok: false, error: String(e?.message ?? e) }));
  return true; // async reply
});
