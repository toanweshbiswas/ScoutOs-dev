import { bustReadCache } from "@/lib/memo";
import { z } from "zod";
import { requireExtension } from "@/lib/auth";
import { body, json, route } from "@/lib/http";
import { applyConnectionsFailure } from "@/lib/linkedin";

const Input = z.object({
  reason: z.enum(["logged_out", "rate_limited", "not_found", "error"]),
  detail: z.string().max(500).default(""),
});

export const POST = route(async (req: Request) => {
  const { userId, kind } = await requireExtension(req);
  const { reason, detail } = await body(req, Input);
  await applyConnectionsFailure(userId, reason, detail, kind === "vm");
  bustReadCache();
  return json({ ok: true });
});
