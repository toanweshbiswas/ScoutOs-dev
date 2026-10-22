import type { PersonOpts } from "@/components/local-person";
import { recheckTiers } from "./recheck";
import { settings } from "./settings";

// The settings the on-device screens need to match the server: the feed window and the re-check schedule.
export function localPersonOpts(): PersonOpts {
  const tiers = recheckTiers();
  const days = (t: string) => tiers.find((x) => x.tier === t)!.everyDays;
  return {
    feedDays: settings().FEED_DAYS,
    recheck: { everyDays: { close: days("close"), active: days("active"), everyone: days("everyone") }, activeWindowDays: settings().RECHECK_ACTIVE_WINDOW_DAYS },
  };
}
