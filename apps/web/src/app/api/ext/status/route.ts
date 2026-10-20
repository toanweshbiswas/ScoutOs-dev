import { z } from "zod";
import { RENEW_WITHIN_DAYS, requireExtension } from "@/lib/auth";
import { body, json, route } from "@/lib/http";
import { recordIdentity, reportStatus } from "@/lib/linkedin";

const Input = z.object({
  state: z.enum(["connected", "needs_auth"]),
  // Who this device is signed in to LinkedIn as (from /voyager/api/me), when it knows.
  me: z
    .object({ memberId: z.string().regex(/^\d+$/).nullable(), slug: z.string().min(1).max(200), name: z.string().max(200).nullable() })
    .optional(),
});

export const POST = route(async (req: Request) => {
  const { userId, deviceId, expiresAt } = await requireExtension(req);
  const { state, me } = await body(req, Input);
  await reportStatus(userId, state);
  const wrongAccount = await recordIdentity(userId, deviceId, me ?? null);
  // Tells the extension when to renew, so the token never runs out while it's in use.
  const renew = expiresAt.getTime() - Date.now() < RENEW_WITHIN_DAYS * 86_400_000;
  return json({ ok: true, tokenExpiresAt: expiresAt.toISOString(), renew, ...(wrongAccount ? { wrongAccount } : {}) });
});
