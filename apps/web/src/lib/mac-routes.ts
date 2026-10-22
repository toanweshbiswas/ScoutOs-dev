// The screens the Mac app draws itself from its on-device copy, in one page (app/mac): Home, People, a person,
// Notes, groups and Search. Anything else (Settings, Runs, Ask, Admin, sign-in, the other People tabs…) is a
// normal page from the server; ?source=server forces the server's version of any screen. Used by the proxy
// (src/proxy.ts), which sends these to the Mac app's page, and by links (components/nav.tsx), which switch
// between them without a server trip.
export function macRoute(href: string): boolean {
  let u: URL;
  try {
    u = new URL(href, "http://app");
  } catch {
    return false;
  }
  if (u.origin !== "http://app" && (typeof location === "undefined" || u.origin !== location.origin)) return false;
  if (u.searchParams.get("source") === "server") return false;
  const p = u.pathname;
  if (p === "/" || p === "/notes" || p === "/search") return true;
  if (p === "/people") return !u.searchParams.get("tab") || ["starred", "founder"].includes(u.searchParams.get("tab")!);
  return /^\/people\/[0-9a-f-]{36}$/.test(p) || /^\/groups\/[^/]+$/.test(p);
}
