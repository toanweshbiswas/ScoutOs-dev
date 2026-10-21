import { cookies } from "next/headers";
import { cache } from "react";
import { db, one, type Db } from "./db";

// Times in the user's own time zone. The server runs in UTC (Netlify), so anything shown as a clock time or
// split by day ("today's run", when the daily limit resets, reminders) has to use the user's zone, which the
// browser reports in the "tz" cookie (see bootScript) and which is saved in user_prefs for the background sync.

export const TZ_COOKIE = "tz";

export function validTimeZone(tz: string | null | undefined): string | null {
  if (!tz || tz.length > 64) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

// The saved zone, for code with no browser around (the sync agent's lease). UTC until the user has opened the app.
export async function storedTimeZone(d: Db, userId: string): Promise<string> {
  const r = await one<{ timezone: string | null }>(d, "select timezone from user_prefs where user_id = $1", [userId]);
  return validTimeZone(r?.timezone) ?? "UTC";
}

// The zone for this page view: the browser's (saved when it changes), else the saved one.
export const userTimeZone = cache(async (userId: string): Promise<string> => {
  const fromBrowser = validTimeZone(decodeURIComponent((await cookies()).get(TZ_COOKIE)?.value ?? ""));
  const d = await db();
  const saved = await storedTimeZone(d, userId);
  if (fromBrowser && fromBrowser !== saved) {
    await d.query(
      `insert into user_prefs (user_id, timezone) values ($1, $2)
       on conflict (user_id) do update set timezone = excluded.timezone, updated_at = now()`,
      [userId, fromBrowser],
    );
    return fromBrowser;
  }
  return fromBrowser ?? saved;
});

// "2026-10-21": the calendar day in the zone.
export const dayKey = (tz: string, d: Date = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

// How far the zone is ahead of UTC at that instant, in ms (India: +5h30m).
function offsetMs(tz: string, at: number): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(at))
      .map((x) => [x.type, x.value]),
  );
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(at / 1000) * 1000;
}

// Midnight at the start of the day `d` falls on, in the zone.
export function startOfDay(tz: string, d: Date = new Date()): Date {
  const local = Date.parse(`${dayKey(tz, d)}T00:00:00Z`);
  let t = local - offsetMs(tz, local);
  t = local - offsetMs(tz, t); // once more, in case midnight is near a daylight-saving change
  return new Date(t);
}

export const fmtTime = (d: Date, tz: string) => d.toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });

export function fmtDate(d: Date, tz: string) {
  const sameYear = dayKey(tz, d).slice(0, 4) === dayKey(tz).slice(0, 4);
  return d.toLocaleDateString("en-US", { timeZone: tz, month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

// "today", "tomorrow", "yesterday" or "Wed, Oct 22", in the zone.
export function relDay(d: Date, tz: string): string {
  const days = Math.round((Date.parse(dayKey(tz, d)) - Date.parse(dayKey(tz))) / 86_400_000);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return d.toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" });
}

// "10:54 AM today", "5:24 AM tomorrow".
export const fmtWhen = (d: Date, tz: string) => `${fmtTime(d, tz)} ${relDay(d, tz)}`;

// A readable name for the zone: "India time", else the IANA id's city ("New York time").
export function zoneName(tz: string): string {
  const long = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "long" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value;
  return long?.replace(/ Standard Time$| Daylight Time$/, " time") ?? tz;
}
