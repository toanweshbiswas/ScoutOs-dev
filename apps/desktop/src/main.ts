import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, powerMonitor, powerSaveBlocker, shell, Tray, type IpcMainInvokeEvent } from "electron";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Agent, CHROME_UA, LINKEDIN_PARTITION } from "./agent";

// SapienOs for Mac: the web app in a window, a LinkedIn login window, and the sync agent in the
// background with a menu-bar icon, so syncing continues while the window is closed.

declare const __DEFAULT_APP_URL__: string;

// Which web app the window opens, first match wins:
//   1. MESH_APP_URL in the environment (development, testing)
//   2. "appUrl" in config.json in the app's data folder (Menu bar → Change server…)
//   3. the URL baked in at build time (MESH_APP_URL when running `pnpm dist`)
// Plain http is only accepted for localhost.
const configFile = () => path.join(app.getPath("userData"), "config.json");
function validOrigin(raw: unknown): string | null {
  try {
    const u = new URL(String(raw));
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    return u.protocol === "https:" || (u.protocol === "http:" && local) ? u.origin : null;
  } catch {
    return null;
  }
}
function resolveAppUrl(): string {
  const fromEnv = validOrigin(process.env.MESH_APP_URL);
  if (fromEnv) return fromEnv;
  try {
    const fromFile = validOrigin(JSON.parse(readFileSync(configFile(), "utf8")).appUrl);
    if (fromFile) return fromFile;
  } catch {}
  return validOrigin(__DEFAULT_APP_URL__) ?? "http://localhost:3200";
}
let APP_URL = "";

// Opens config.json (creating it with the current server) so the user can point the app elsewhere.
function editServerConfig() {
  if (!existsSync(configFile())) writeFileSync(configFile(), JSON.stringify({ appUrl: APP_URL }, null, 2) + "\n");
  void shell.openPath(configFile());
}
const LOGGED_IN = /^https:\/\/www\.linkedin\.com\/(feed|in\/|mynetwork|messaging|jobs|notifications|home|sales)/;

let mainWindow: BrowserWindow | null = null;
let loginWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let agent: Agent; // created once the app is ready (it needs the data folder)

// The app is called SapienOs, but its data folder (and the macOS keychain entry that encrypts the LinkedIn
// login cookies) still carry the name it was first installed under. Keeping that internal name means the
// rename didn't sign anyone out of LinkedIn or unpair the app.
const APP_NAME = "SapienOs";
app.setName("Mesh clone");
app.setAboutPanelOptions({ applicationName: APP_NAME });
// Separate data folder for tests or a second profile; LinkedIn login and pairing live in here.
if (process.env.MESH_USER_DATA) app.setPath("userData", process.env.MESH_USER_DATA);

if (!app.requestSingleInstanceLock()) app.quit();

// ───────────── Google sign-in through the browser ─────────────
// Google won't show its sign-in page inside an app's own window, so "Continue with Google" opens the normal
// browser. The app keeps a secret for that attempt and sends only its hash along; when you're done the
// browser opens sapienos://auth?code=…, and the app trades code + secret for a session in its window.
const PROTOCOL = "sapienos";
if (!process.env.MESH_USER_DATA) app.setAsDefaultProtocolClient(PROTOCOL);
let pendingAuthLink: string | null = null;

// The secret for the sign-in in progress, kept on disk for 15 minutes rather than only in memory, so the
// hand-back still works if the app was restarted or the browser took a while.
const SIGN_IN_TTL_MS = 15 * 60_000;
const signInFile = () => path.join(app.getPath("userData"), "signin.json");
function saveVerifier(verifier: string) {
  try {
    writeFileSync(signInFile(), JSON.stringify({ verifier, at: Date.now() }), { mode: 0o600 });
  } catch {}
}
function takeVerifier(): string | null {
  try {
    const { verifier, at } = JSON.parse(readFileSync(signInFile(), "utf8")) as { verifier: string; at: number };
    rmSync(signInFile(), { force: true });
    return typeof verifier === "string" && Date.now() - at < SIGN_IN_TTL_MS ? verifier : null;
  } catch {
    return null;
  }
}

const isGoogleStart = (url: string) => {
  try {
    const u = new URL(url);
    return u.origin === new URL(APP_URL).origin && u.pathname === "/auth/google";
  } catch {
    return false;
  }
};

// Opens Google in the browser and shows "Finish signing in in your browser" in the window meanwhile.
function startBrowserSignIn(url: string) {
  const verifier = randomBytes(32).toString("base64url");
  saveVerifier(verifier);
  const u = new URL(url);
  u.searchParams.set("desktop", createHash("sha256").update(verifier).digest("base64url"));
  void shell.openExternal(u.toString());
  const intent = u.searchParams.get("intent") === "signup" ? "signup" : "login";
  void mainWindow?.loadURL(`${APP_URL}/signin/waiting?intent=${intent}`);
}

function handleAuthLink(link: string) {
  if (!app.isReady() || !APP_URL) {
    pendingAuthLink = link;
    return;
  }
  let code: string | null = null;
  try {
    const u = new URL(link);
    // sapienos://open, from "Open the Mac app" on the web page: just bring the window up.
    if (u.protocol === `${PROTOCOL}:` && u.hostname === "open") return showMain();
    if (u.protocol === `${PROTOCOL}:` && u.hostname === "auth") code = u.searchParams.get("code");
  } catch {
    return;
  }
  if (!code) return;
  showMain();
  const verifier = takeVerifier();
  // No sign-in in progress here (too old, or started on another Mac): say so instead of doing nothing.
  if (!verifier) void mainWindow?.loadURL(`${APP_URL}/login?error=expired`);
  else void mainWindow?.loadURL(`${APP_URL}/auth/desktop?${new URLSearchParams({ code, verifier })}`);
  mainWindow?.focus();
}

app.on("open-url", (e, url) => {
  e.preventDefault();
  handleAuthLink(url);
});
app.on("second-instance", () => void app.whenReady().then(() => showMain()));

// ───────────── windows ─────────────

function showMain(opts: { inactive?: boolean } = {}) {
  if (mainWindow) {
    if (opts.inactive) mainWindow.showInactive();
    else {
      mainWindow.show();
      mainWindow.focus();
    }
    return;
  }
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 720,
    minHeight: 520,
    title: APP_NAME,
    backgroundColor: "#111215",
    show: false, // shown explicitly below, so auto-start at login can show it without stealing focus
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true },
  });
  // The title bar always says SapienOs, not whatever the loaded page's <title> is (an old page, the
  // offline screen, a sign-in page).
  mainWindow.on("page-title-updated", (e) => e.preventDefault());
  void mainWindow.loadURL(APP_URL);
  watchForBlankOrOffline(mainWindow);
  mainWindow.webContents.on("will-navigate", (e, url) => {
    if (!isGoogleStart(url)) return;
    e.preventDefault();
    startBrowserSignIn(url);
  });
  // Anything outside the app opens in the user's browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (e, url) => {
    if (new URL(url).origin !== APP_URL && !url.startsWith("data:")) {
      e.preventDefault();
      void shell.openExternal(url);
    }
  });
  // Signing out of SapienOs on the page (any Sign out button) also stops syncing for that account.
  const onNavigate = (_e: unknown, url: string) => {
    if (isSignedOutPage(url)) void stopSyncAfterSignOut();
  };
  mainWindow.webContents.on("did-navigate", onNavigate);
  mainWindow.webContents.on("did-navigate-in-page", onNavigate);
  // Closing the window keeps the app (and syncing) alive in the menu bar.
  mainWindow.on("close", (e) => {
    if (!quitting) {
      e.preventDefault();
      mainWindow?.hide();
    }
  });
  // Show the window now (it was created hidden). Auto-start at login shows it inactive so it doesn't steal focus
  // from what the user is doing; a normal open focuses it. Either way the window is visible, so the app never
  // looks like it silently failed to start.
  if (opts.inactive) mainWindow.showInactive();
  else {
    mainWindow.show();
    mainWindow.focus();
  }
  mainWindow.on("closed", () => (mainWindow = null));
}

// ───────────── signing out of SapienOs ─────────────

const isSignedOutPage = (url: string) => {
  try {
    const u = new URL(url);
    return u.origin === APP_URL && u.pathname === "/login" && u.searchParams.get("signed_out") === "1";
  } catch {
    return false;
  }
};

// Forgets this Mac's sync pairing, so nothing syncs for an account that isn't signed in here. Signing in
// again pairs it again automatically.
async function stopSyncAfterSignOut() {
  if ((await agent.state()).paired) await agent.unpair();
}

// Menu bar → "Sign out of SapienOs": ends the session on the server (from the window, which holds the
// cookie), then shows the login page.
async function signOutOfApp() {
  showMain();
  const wc = mainWindow!.webContents;
  if (wc.getURL().startsWith(APP_URL)) {
    await wc.executeJavaScript(`fetch("/auth/signout", { method: "POST", redirect: "manual" }).catch(() => {})`).catch(() => {});
  }
  await wc.session.cookies.remove(APP_URL, "session").catch(() => {});
  await stopSyncAfterSignOut();
  void mainWindow?.loadURL(`${APP_URL}/login?signed_out=1`);
}

// The window shows a live web app, so it has to survive the server being down or restarting:
// - if a load fails, show a small "reconnecting" screen and retry every few seconds;
// - if a page finishes loading but stays empty (an interrupted reload), reload it, a few times at most.
const offlineHtml = () => `<!doctype html><meta charset="utf-8"><title>SapienOs</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;background:#111215;color:#9a9ea8;font:14px -apple-system,system-ui,sans-serif">
<div style="text-align:center"><div style="color:#fff;font-size:15px;margin-bottom:6px">Can't reach SapienOs</div>
Reconnecting to ${APP_URL} …</div></body>`;

function watchForBlankOrOffline(win: BrowserWindow) {
  let retry: NodeJS.Timeout | null = null;
  let retryDelay = 2000; // reconnect quickly on the first failure, backing off to a cap so a long outage isn't hammered
  let blankReloads = 0;
  let blankWindowStart = Date.now();
  const wc = win.webContents;
  const scheduleRetry = () => {
    if (retry) return;
    retry = setTimeout(() => {
      retry = null;
      retryDelay = Math.min(retryDelay * 2, 8000);
      if (!win.isDestroyed()) void win.loadURL(APP_URL);
    }, retryDelay);
  };
  wc.on("did-fail-load", (_e, code, _desc, url, isMainFrame) => {
    // -3 is a navigation the app itself aborted (e.g. a redirect); not an outage.
    if (!isMainFrame || code === -3 || !url.startsWith(APP_URL)) return;
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(offlineHtml())}`);
    scheduleRetry();
  });
  // A 5xx response (e.g. nginx's "502 Bad Gateway" while the backend is down or restarting) is a COMPLETED
  // navigation, so did-fail-load never fires and the page's content isn't the app's own error page. Treat it as an
  // outage: show the reconnecting page and keep retrying until the server is healthy, so the user never sits on it.
  wc.on("did-navigate", (_e, url, httpResponseCode) => {
    if (!url.startsWith(APP_URL) || httpResponseCode < 500) return;
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(offlineHtml())}`);
    scheduleRetry();
  });
  wc.on("did-finish-load", () => {
    if (!wc.getURL().startsWith(APP_URL)) return;
    retryDelay = 2000; // reached the server again; reset the backoff for next time
    setTimeout(async () => {
      if (win.isDestroyed() || !wc.getURL().startsWith(APP_URL)) return;
      // Recover from two broken end-states: a blank window (interrupted load), and the web app's error page
      // ("This page couldn't load"), which Next.js renders on a transient server error or a stale client/server
      // bundle mismatch. A hard reload (fresh assets) clears both; cap the attempts so a real outage isn't hammered.
      const probe = await wc
        .executeJavaScript(
          "(() => { const t = document.body ? document.body.innerText : ''; return { blank: t.trim().length === 0, err: /couldn.t load|Reload to try again/i.test(t) }; })()",
        )
        .catch(() => ({ blank: false, err: false }));
      if (!probe.blank && !probe.err) return;
      if (Date.now() - blankWindowStart > 5 * 60_000) {
        blankWindowStart = Date.now();
        blankReloads = 0;
      }
      if (blankReloads++ < 3) wc.reloadIgnoringCache();
    }, 5000);
  });
  // A crashed or killed renderer also comes back on its own.
  wc.on("render-process-gone", () => scheduleRetry());
}

// LinkedIn's real login page in its own window and session. Unlike Mesh, verification steps (codes,
// captchas) can be completed here, because it's a full browser window the user drives.
function openLinkedInLogin() {
  if (loginWindow) return loginWindow.focus();
  loginWindow = new BrowserWindow({
    width: 480,
    height: 720,
    title: "Sign in to LinkedIn",
    parent: mainWindow ?? undefined,
    webPreferences: { partition: LINKEDIN_PARTITION, contextIsolation: true, sandbox: true },
  });
  loginWindow.webContents.setUserAgent(CHROME_UA);
  const check = async (url: string) => {
    if (LOGGED_IN.test(url) && (await agent.hasLinkedInSession())) {
      loginWindow?.close();
      await agent.linkedInLoggedIn();
      notifyPage();
    }
  };
  loginWindow.webContents.on("did-navigate", (_e, url) => void check(url));
  loginWindow.webContents.on("did-navigate-in-page", (_e, url) => void check(url));
  loginWindow.on("closed", () => (loginWindow = null));
  void loginWindow.loadURL("https://www.linkedin.com/login");
}

// ───────────── bridge to the web app (see preload.ts) ─────────────

// Only the app's own pages may pair or drive the agent.
const fromApp = (e: IpcMainInvokeEvent) => {
  try {
    return new URL(e.senderFrame?.url ?? "").origin === APP_URL;
  } catch {
    return false;
  }
};

ipcMain.handle("agent:state", async (e) => (fromApp(e) ? agent.state() : null));
ipcMain.handle("agent:pair", async (e, msg: { token: string; deviceId?: string; expiresAt?: string }) => {
  if (!fromApp(e)) return { ok: false, error: "not allowed" };
  try {
    await agent.pair({ token: msg.token, deviceId: msg.deviceId, expiresAt: msg.expiresAt, apiBase: APP_URL });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});
ipcMain.handle("agent:linkedin-login", async (e) => {
  if (fromApp(e)) openLinkedInLogin();
});
ipcMain.handle("agent:run", async (e) => (fromApp(e) ? agent.run() : null));

// Lets the open page refresh its status after something changes in the main process.
function notifyPage() {
  mainWindow?.webContents.send("agent:changed");
}

// ───────────── update notice ─────────────
// The app can't update itself silently until it's signed with an Apple developer certificate, so it checks the
// latest release (the public releases repo the download page uses) at launch and every 6 hours, and offers the
// download page: a dialog once per new version, and a line in the menu bar menu until it's installed.
const RELEASES_API = "https://api.github.com/repos/toanweshbiswas/sapienos-releases/releases/latest";
const updateFile = () => path.join(app.getPath("userData"), "update.json");
// For testing the notice: pretend to be an older version.
const currentVersion = () => process.env.SAPIENOS_PRETEND_VERSION || app.getVersion();
let availableVersion: string | null = null;

const versionParts = (v: string) => v.replace(/^v/, "").split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
function isNewer(candidate: string, current: string) {
  const a = versionParts(candidate);
  const b = versionParts(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}
const openDownloadPage = () => void shell.openExternal(`${APP_URL}/download`);

async function checkForUpdates(manual = false) {
  let latest: string | null = null;
  try {
    const r = await fetch(RELEASES_API, { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(10_000) });
    if (r.ok) latest = ((await r.json()) as { tag_name?: string }).tag_name?.replace(/^v/, "") ?? null;
  } catch {}
  if (!latest) {
    if (manual) void dialog.showMessageBox({ type: "warning", message: "Couldn't check for updates", detail: "Check your internet connection and try again." });
    return;
  }
  availableVersion = isNewer(latest, currentVersion()) ? latest : null;
  void updateTray();
  if (!availableVersion) {
    if (manual) void dialog.showMessageBox({ type: "info", message: `You're up to date`, detail: `${APP_NAME} ${currentVersion()} is the latest version.` });
    return;
  }
  let dismissed: string | null = null;
  try {
    dismissed = (JSON.parse(readFileSync(updateFile(), "utf8")) as { dismissed?: string }).dismissed ?? null;
  } catch {}
  if (!manual && dismissed === availableVersion) return; // asked once for this version; the menu bar line stays
  const { response } = await dialog.showMessageBox({
    type: "info",
    buttons: ["Download", "Later"],
    defaultId: 0,
    cancelId: 1,
    message: `${APP_NAME} ${availableVersion} is available`,
    detail: `You have ${currentVersion()}. Download the new version, quit ${APP_NAME}, and replace it in Applications. Your sign-in and data stay as they are.`,
  });
  if (response === 0) openDownloadPage();
  try {
    writeFileSync(updateFile(), JSON.stringify({ dismissed: availableVersion }));
  } catch {}
}

// ───────────── keeping the Mac awake while syncing ─────────────
// Syncing only happens while the Mac is awake, so a Mac that idles to sleep fetches far below its daily limit.
// While profiles are waiting (the last check stopped for time, or between two profiles) the app stops idle
// sleep; once there's nothing to do, today's limit is reached or LinkedIn asked to pause, it lets the Mac
// sleep again. The display still sleeps, and closing the lid still sleeps the Mac.
let keepAwakeId: number | null = null;
async function updateKeepAwake() {
  const s = await agent.state();
  const t = s.lastTick;
  const working = s.paired && Boolean(s.linkedInSession) && t?.state === "ok" && (t.reason === "budget" || t.reason === "spacing");
  if (working && keepAwakeId === null) keepAwakeId = powerSaveBlocker.start("prevent-app-suspension");
  if (!working && keepAwakeId !== null) {
    powerSaveBlocker.stop(keepAwakeId);
    keepAwakeId = null;
  }
}

// ───────────── menu bar ─────────────

async function updateTray() {
  if (!tray) return;
  const s = await agent.state();
  const t = s.lastTick;
  const status = !s.paired
    ? "Not connected: open the app and sign in"
    : !s.linkedInSession || t?.state === "needs_auth"
      ? "Signed out of LinkedIn"
      : t?.state === "wrong_account"
        ? `Signed in to LinkedIn as ${t.signedInAs}, but this workspace syncs ${t.expected}`
      : t?.state === "ok" && t.reason === "rate_limited"
        ? "Paused: LinkedIn is limiting requests"
        : t?.state === "error"
          ? `Error: ${t.detail}`
          : "Syncing";
  const needsYou = !s.paired || !s.linkedInSession || t?.state === "needs_auth" || t?.state === "wrong_account";
  tray.setToolTip(`${APP_NAME}: ${status}`);
  tray.setTitle(needsYou ? "!" : "");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      ...(availableVersion ? [{ label: `Update available: ${availableVersion} → Download`, click: openDownloadPage }, { type: "separator" as const }] : []),
      { label: status, enabled: false },
      ...(keepAwakeId !== null ? [{ label: "Keeping this Mac awake while profiles sync", enabled: false }] : []),
      { type: "separator" },
      { label: `Open ${APP_NAME}`, click: () => showMain() },
      { label: `Sign out of ${APP_NAME}`, click: () => void signOutOfApp() },
      s.linkedInSession
        ? { label: "Sign out of LinkedIn", click: () => void agent.signOutOfLinkedIn() }
        : { label: "Sign in to LinkedIn…", click: openLinkedInLogin },
      { label: "Sync now", enabled: s.paired, click: () => void agent.run() },
      { label: `Server: ${new URL(APP_URL).host}`, enabled: false },
      { label: "Change server… (edit, then quit and reopen)", click: editServerConfig },
      {
        label: "Start at login",
        type: "checkbox",
        checked: app.getLoginItemSettings().openAtLogin,
        click: (item) => {
          app.setLoginItemSettings({ openAtLogin: item.checked, openAsHidden: true });
          // Record an explicit OFF so ensureLoginItem() never forces it back on; clear it when turned back on.
          try {
            if (item.checked) rmSync(loginDisabledFile(), { force: true });
            else writeFileSync(loginDisabledFile(), JSON.stringify({ at: Date.now() }), { mode: 0o600 });
          } catch {}
        },
      },
      { type: "separator" },
      { label: "Quit", click: () => app.quit() },
    ]),
  );
}

// ───────────── always-on: start at login by default ─────────────
// Syncing only runs while the app is running, so the app starts at login (hidden, in the menu bar) by default.
// "Start at login" is ON by default and self-healing: we re-assert it on every launch so a failed or later-cleared
// registration can't silently leave the app not starting on boot. The ONLY exception is when the user explicitly
// turns it off in the menu bar — that's recorded in a marker file and always respected (never forced back on).
const loginDisabledFile = () => path.join(app.getPath("userData"), "login-disabled.json");
function ensureLoginItem() {
  if (process.env.MESH_USER_DATA) return; // tests / second profile: don't touch the real login items
  if (existsSync(loginDisabledFile())) return; // user chose off; respect it
  try {
    app.setLoginItemSettings({ openAtLogin: true, openAsHidden: true });
  } catch {}
}

// ───────────── lifecycle ─────────────

// macOS's default menu names items after the internal app name; spell out SapienOs instead.
function setAppMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: APP_NAME,
        submenu: [
          { role: "about", label: `About ${APP_NAME}` },
          { label: "Check for Updates…", click: () => void checkForUpdates(true) },
          { type: "separator" },
          { label: `Sign out of ${APP_NAME}`, click: () => void signOutOfApp() },
          { type: "separator" },
          { role: "hide", label: `Hide ${APP_NAME}` },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit", label: `Quit ${APP_NAME}` },
        ],
      },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
    ]),
  );
}

app.whenReady().then(() => {
  setAppMenu();
  APP_URL = resolveAppUrl();
  if (pendingAuthLink) setTimeout(() => handleAuthLink(pendingAuthLink!), 0);
  agent = new Agent();
  ensureLoginItem();
  const icon = nativeImage.createFromPath(path.join(__dirname, "..", "assets", "trayTemplate.png"));
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  agent.onChange = () => {
    void updateKeepAwake().then(updateTray);
    notifyPage();
  };
  void updateTray();
  // On a manual launch, show the window. On an auto-start at login (openAsHidden), stay silently in the menu bar —
  // the tray icon (and a "!" badge when it needs you) shows it's running — so the app lives in the background and
  // never pops a window on every boot. Sync runs regardless of whether a window is open.
  if (!app.getLoginItemSettings().wasOpenedAsHidden) showMain();
  agent.start();
  // When the Mac wakes from sleep or the screen unlocks, sync right away instead of waiting for the next 60s
  // tick (onChange refreshes the menu bar). On suspend the Mac stops anyway and the server fails over to the VM.
  const wake = () => void agent.run();
  powerMonitor.on("resume", wake);
  powerMonitor.on("unlock-screen", wake);
  setTimeout(() => void checkForUpdates(), 5_000);
  setInterval(() => void checkForUpdates(), 6 * 60 * 60_000);
});

app.on("activate", () => APP_URL && showMain());
app.on("before-quit", () => {
  quitting = true;
  agent.stop();
});
// Stay in the menu bar when every window is closed.
app.on("window-all-closed", () => {});
