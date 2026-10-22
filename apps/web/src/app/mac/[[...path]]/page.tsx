import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { MacScreens } from "@/components/mac/screens";
import { isAdminEmail } from "@/lib/admin";
import { currentUser } from "@/lib/auth";
import { db, one } from "@/lib/db";
import { voyagerConfig } from "@/lib/linkedin";
import type { MacOpts } from "@/lib/local/home";
import { drawsLocally, LOCAL_COOKIE } from "@/lib/local-mode";
import { localPersonOpts } from "@/lib/mac-app";
import { paceLabel, settings } from "@/lib/settings";
import { userTimeZone } from "@/lib/time";

// The app's single page drawn from the on-device copy (components/mac/screens.tsx). The proxy (src/proxy.ts) serves
// Home, People, a person, Notes, groups and Search from here in the Mac app (and a browser with a complete copy); the screens read the on-device copy, so the server only
// sends what that copy doesn't hold: the account's email and a few settings.
export default async function MacPage({ params }: { params: Promise<{ path?: string[] }> }) {
  const { path } = await params;
  // Where the copy isn't used, these addresses are the server's pages.
  if (!drawsLocally((await headers()).get("user-agent") ?? "", (await cookies()).get(LOCAL_COOKIE)?.value)) redirect(`/${(path ?? []).join("/")}`);
  const { userId } = await currentUser();
  await userTimeZone(userId); // saves the Mac's time zone if it changed (the background sync uses it)
  const d = await db();
  const [me, devices, acct] = await Promise.all([
    one<{ email: string | null }>(d, "select email from auth.users where id = $1", [userId]),
    one<{ n: number }>(d, "select count(*)::int as n from extension_devices where user_id = $1 and revoked_at is null and last_seen_at > now() - interval '7 days'", [userId]),
    one<{ bound_name: string | null; bound_slug: string | null }>(d, "select bound_name, bound_slug from linkedin_accounts where user_id = $1", [userId]),
  ]);
  const { spacingMs, jitterMs } = voyagerConfig();
  const opts: MacOpts = {
    ...localPersonOpts(),
    newConnectionDays: settings().NEW_CONNECTION_DAYS,
    defaultCap: settings().LINKEDIN_DEFAULT_DAILY_CAP,
    maxCap: settings().LINKEDIN_MAX_DAILY_CAP,
    pace: paceLabel(spacingMs, jitterMs),
    email: me?.email ?? null,
    admin: isAdminEmail(me?.email),
    unlinkedState: devices?.n ? "not_linked" : "no_device",
    linkedin: { name: acct?.bound_name ?? null, handle: acct?.bound_slug ?? null },
  };
  return <MacScreens opts={opts} />;
}

export const dynamic = "force-dynamic";
