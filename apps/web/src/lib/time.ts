import { cookies } from "next/headers";
import { cache } from "react";
import { db, one, type Db } from "./db";
import { validTimeZone } from "./zone";

export * from "./zone";

// Times in the user's own time zone. The server runs in UTC (Netlify), so anything shown as a clock time or
// split by day ("today's run", when the daily limit resets, reminders) has to use the user's zone, which the
// browser reports in the "tz" cookie (see bootScript) and which is saved in user_prefs for the background sync.

export const TZ_COOKIE = "tz";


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

