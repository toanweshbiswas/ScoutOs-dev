import { bustReadCache } from "@/lib/memo";
import { LinkedInProfile } from "@mesh/core";
import { requireExtension } from "@/lib/auth";
import { body, json, route } from "@/lib/http";
import { applyProfileResult } from "@/lib/linkedin";

export const POST = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { userId, deviceId } = await requireExtension(req);
  const { id } = await ctx.params;
  await applyProfileResult(userId, deviceId, id, await body(req, LinkedInProfile));
  bustReadCache();
  return json({ ok: true });
});
