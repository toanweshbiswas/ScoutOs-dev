import { requireExtension } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { lease, rehostPendingAvatars } from "@/lib/linkedin";

export const POST = route(async (req: Request) => {
  const { userId, deviceId, kind } = await requireExtension(req);
  const result = await lease(userId, deviceId, kind === "vm");
  // Each check-in also re-hosts a few queued profile photos (from imported connections), within a short budget.
  await rehostPendingAvatars(userId, 2_500).catch((e) => console.warn("[avatars] pending re-host failed:", e instanceof Error ? e.message : e));
  return json(result);
});

// Where the host allows it (Vercel), give a sync upload up to a minute instead of the default.
export const maxDuration = 60;
