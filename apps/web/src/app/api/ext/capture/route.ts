import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { requireExtension } from "@/lib/auth";
import { captureVoyager } from "@/lib/env";
import { body, HttpError, json, route } from "@/lib/http";

// Dev only. Saves the raw LinkedIn responses for one profile refresh or one connections page to
// apps/web/.captures/ (gitignored) so the parsers can be fixed against real shapes. These files hold real
// profile data: keep them local, and turn shapes into redacted fixtures before anything is committed.
const Input = z.object({
  kind: z.enum(["profile", "connections"]),
  label: z.string().max(200),
  result: z.unknown(),
  responses: z.array(z.object({ path: z.string(), status: z.number(), body: z.unknown() })).max(10),
});

export const POST = route(async (req: Request) => {
  if (!captureVoyager()) throw new HttpError(404, "not_found");
  await requireExtension(req);
  const data = await body(req, Input);
  const dir = path.resolve(process.cwd(), ".captures");
  await mkdir(dir, { recursive: true });
  const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${data.kind}-${data.label.replace(/[^a-z0-9-]/gi, "_")}.json`;
  await writeFile(path.join(dir, name), JSON.stringify(data, null, 2));
  return json({ ok: true, file: name });
});
