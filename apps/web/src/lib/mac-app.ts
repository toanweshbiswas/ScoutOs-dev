import { headers } from "next/headers";
import type { PersonOpts } from "@/components/local-person";
import { recheckTiers } from "./recheck";
import { settings } from "./settings";

// Is this request from the Mac app's window? There the screens that have moved to the on-device copy
// (offline-first, docs/powersync.md) draw from it; ?source=server is the way back to the server's version.
export async function readsLocally(source?: string): Promise<boolean> {
  return source !== "server" && /Electron\//.test((await headers()).get("user-agent") ?? "");
}

// The settings the on-device screens need to match the server: the feed window and the re-check schedule.
export function localPersonOpts(): PersonOpts {
  const tiers = recheckTiers();
  const days = (t: string) => tiers.find((x) => x.tier === t)!.everyDays;
  return {
    feedDays: settings().FEED_DAYS,
    recheck: { everyDays: { close: days("close"), active: days("active"), everyone: days("everyone") }, activeWindowDays: settings().RECHECK_ACTIVE_WINDOW_DAYS },
  };
}
