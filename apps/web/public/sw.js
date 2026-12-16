// SapienOs Mac app: lets the app open and move around with no internet (offline-first, docs/powersync.md).
// Registered only in the Mac app's window (components/mac/screens.tsx); the website never installs it.
//
// - The app's own screens (Home, People, a person, Notes, groups, Search) are one page drawn from the on-device
//   copy. Opening one asks the server first (up to a few seconds) and keeps the answer; with no answer, the last
//   kept one is used. The page reads the address itself, so any kept screen opens the right one.
// - The app's code (/_next/static, hashed, never changes) and the copy's database worker (/@powersync) are kept
//   and served from here.
// - Everything else (sign-in, Settings, the API, sync) always goes to the network; while offline, opening one of
//   those pages shows a short "needs the internet" page.
//
// Nothing personal is kept beyond what the app's page itself contains; signing out deletes all of it
// (LocalDataSignedOut in components/local-data.tsx).

const VERSION = 2;
const PAGES = `sapienos-pages-v${VERSION}`;
const CODE = `sapienos-code-v${VERSION}`;
const CODE_MAX = 600; // files; the oldest go first once there are more (old app versions' code)
const NETWORK_WAIT_MS = 4000;
const NAV_RETRIES = 3; // extra attempts before giving up on a network-only page
const NAV_RETRY_DELAY_MS = 700; // wait between attempts, to ride out the brief network gap on sleep/wake

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith("sapienos-") && k !== PAGES && k !== CODE) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

// Same list as lib/mac-routes.ts.
function macRoute(url) {
  if (url.searchParams.get("source") === "server") return false;
  const p = url.pathname;
  if (p === "/" || p === "/notes" || p === "/search") return true;
  if (p === "/people") return !url.searchParams.get("tab") || ["starred", "founder"].includes(url.searchParams.get("tab"));
  return /^\/people\/[0-9a-f-]{36}$/.test(p) || /^\/groups\/[^/]+$/.test(p);
}

const APP_PAGE = "/__app"; // where the latest copy of the app's page is kept

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === "navigate") {
    if (macRoute(url)) e.respondWith(appPage(req));
    else e.respondWith(networkPage(req, url));
    return;
  }
  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/@powersync/")) e.respondWith(code(e, req, url));
});

// Network-only pages (sign-in, Settings, /runs, API-backed screens). A single failed fetch must NOT strand the
// user on the offline page: on Mac sleep/wake the network stack isn't ready for a moment when the window
// re-navigates, so the first fetch can fail while we're really online. Retry a few times before giving up, and
// bail out at once only when the worker knows we're genuinely offline.
async function networkPage(req, url) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await withTimeout(fetch(req), NETWORK_WAIT_MS);
    } catch {
      if (attempt >= NAV_RETRIES || self.navigator.onLine === false) return offlinePage(url);
      await sleep(NAV_RETRY_DELAY_MS);
    }
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function appPage(req) {
  const cache = await caches.open(PAGES);
  try {
    const res = await withTimeout(fetch(req), NETWORK_WAIT_MS);
    // Keep only the real page: not a redirect to sign-in, not an error.
    if (res.ok && !res.redirected && (res.headers.get("content-type") ?? "").includes("text/html")) await cache.put(APP_PAGE, res.clone());
    return res;
  } catch (err) {
    const kept = await cache.match(APP_PAGE);
    if (kept) return kept;
    throw err;
  }
}

async function code(e, req, url) {
  const cache = await caches.open(CODE);
  const kept = await cache.match(req);
  // The database worker's files keep their names across versions: use the kept one, and refresh it.
  const refresh = fetch(req)
    .then(async (res) => {
      if (res.ok) {
        await cache.put(req, res.clone());
        const keys = await cache.keys();
        for (const k of keys.slice(0, Math.max(0, keys.length - CODE_MAX))) await cache.delete(k);
      }
      return res;
    })
    .catch(() => null);
  if (kept) {
    if (url.pathname.startsWith("/@powersync/")) e.waitUntil(refresh);
    return kept;
  }
  return (await refresh) ?? Response.error();
}

function withTimeout(p, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then((v) => (clearTimeout(t), resolve(v)), (err) => (clearTimeout(t), reject(err)));
  });
}

function offlinePage(url) {
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Offline · SapienOs</title>
<style>body{font:15px -apple-system,system-ui,sans-serif;margin:0;display:grid;place-items:center;height:100vh;background:#fff;color:#222}
@media (prefers-color-scheme:dark){body{background:#151515;color:#ddd}a{color:#7ab0ff}}div{max-width:380px;text-align:center;line-height:1.5}a{color:#2563eb}</style>
<div><b>This page needs the internet</b><p>${url.pathname.startsWith("/settings") ? "Settings" : "This page"} opens once you're back online. Home, People, Notes, groups and Search work offline.</p><a href="/">Go to Home</a></div>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}
