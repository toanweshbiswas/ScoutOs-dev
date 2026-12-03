import { bustReadCache } from "@/lib/memo";
import { z } from "zod";
import { requireExtension } from "@/lib/auth";
import { body, json, route } from "@/lib/http";
import { applyFailure } from "@/lib/linkedin";

const Input = z.object({
  reason: z.enum(["logged_out", "rate_limited", "not_found", "error"]),
  detail: z.string().max(500).default(""),
});

export const POST = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { userId, deviceId, kind } = await requireExtension(req);
  const { id } = await ctx.params;
  const { reason, detail } = await body(req, Input);
  await applyFailure(userId, deviceId, id, reason, detail, kind === "vm");
  bustReadCache();
  return json({ ok: true });
});
