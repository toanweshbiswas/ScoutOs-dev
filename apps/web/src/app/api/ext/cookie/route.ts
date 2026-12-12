import { z } from "zod";
import { requireExtension } from "@/lib/auth";
import { body, json, route } from "@/lib/http";
import { clearLinkedInSession, storeLinkedInSession } from "@/lib/linkedin";

// The Mac uploads its LinkedIn session cookie so the VM runner can authenticate as the user while the Mac is
// offline. Stored encrypted at rest (AES-256-GCM); a no-op unless LINKEDIN_COOKIE_KEY is set on the server.
const Input = z.object({
  li_at: z.string().min(1).max(4000),
  jsessionid: z.string().max(400).nullable().optional(),
  // The full LinkedIn cookie jar ({name: value}) so the VM presents the same device cookies as the Mac's browser.
  // Optional: older Mac apps send only li_at/jsessionid and the VM falls back to those.
  jar: z.record(z.string().max(120), z.string().max(4000)).optional(),
});

export const POST = route(async (req: Request) => {
  const { userId } = await requireExtension(req);
  const { li_at, jsessionid, jar } = await body(req, Input);
  const jarJson = jar && Object.keys(jar).length ? JSON.stringify(jar) : null;
  const stored = await storeLinkedInSession(userId, li_at, jsessionid ?? null, jarJson);
  return json({ ok: true, stored });
});

// On logout the Mac wipes the replica so the VM stops using a dead session.
export const DELETE = route(async (req: Request) => {
  const { userId } = await requireExtension(req);
  await clearLinkedInSession(userId);
  return json({ ok: true });
});
