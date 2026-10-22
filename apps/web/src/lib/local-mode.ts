// Which windows keep a copy of the user's data on the device and draw Home, People, a person, Notes, groups and
// Search from it (offline-first, docs/powersync.md). Pure: used by the proxy, the layout and the app page.
//
// - The Mac app always does.
// - A computer's browser saves a copy in the background, and switches to drawing from it once the copy is
//   complete (it sets LOCAL_COOKIE then; signing out clears it). Until then it gets the server's pages.
// - Phones don't keep a copy: a whole network is a lot for one.

export const LOCAL_COOKIE = "local_copy";

export const isMacApp = (ua: string) => /Electron\//.test(ua);
const isPhone = (ua: string) => /iPhone|iPod|Android.*Mobile|Mobile Safari|Windows Phone/.test(ua);

// Whether to keep (or start) a copy on this device.
export const keepsLocalCopy = (ua: string) => isMacApp(ua) || !isPhone(ua);

// Whether this request's screens are drawn from the copy.
export const drawsLocally = (ua: string, cookie: string | undefined) => isMacApp(ua) || (cookie === "1" && keepsLocalCopy(ua));

export const deviceName = (ua: string): "Mac" | "browser" => (isMacApp(ua) ? "Mac" : "browser");
