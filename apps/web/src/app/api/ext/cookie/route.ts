import { z } from "zod";
import { requireExtension } from "@/lib/auth";
import { body, json, route } from "@/lib/http";
import { clearLinkedInSession, storeLinkedInSession } from "@/lib/linkedin";

// The Mac uploads its LinkedIn session cookie so the VM runner can authenticate as the user while the Mac is
// offline. Stored encrypted at rest (AES-256-GCM); a no-op unless LINKEDIN_COOKIE_KEY is set on the server.
const Input = z.object({
  li_at: z.string().min(1).max(4000),
  jsessionid: z.string().max(400).nullable().optional(),
});

export const POST = route(async (req: Request) => {
  const { userId } = await requireExtension(req);
  const { li_at, jsessionid } = await body(req, Input);
  const stored = await storeLinkedInSession(userId, li_at, jsessionid ?? null);
  return json({ ok: true, stored });
});

// On logout the Mac wipes the replica so the VM stops using a dead session.
export const DELETE = route(async (req: Request) => {
  const { userId } = await requireExtension(req);
  await clearLinkedInSession(userId);
  return json({ ok: true });
});
