import { z } from "zod";

export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code);
  }
}

export const json = (data: unknown, status = 200) => Response.json(data, { status });

// Postgres can't store a NUL character or half of a surrogate pair (a broken emoji) in text or jsonb, and
// LinkedIn profiles occasionally contain both. Strip them from every string so one odd profile can't fail
// its save and be retried forever.
const BAD_TEXT = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export function scrub(v: unknown): unknown {
  if (typeof v === "string") return v.replace(BAD_TEXT, "");
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k.replace(BAD_TEXT, ""), scrub(x)]));
  return v;
}

export async function body<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new HttpError(400, "invalid_json");
  }
  const r = schema.safeParse(scrub(raw));
  if (!r.success) throw new HttpError(400, "invalid_input", r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return r.data;
}

// Wraps a route handler: maps HttpError to JSON, hides everything else behind a 500.
export function route<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.code, message: e.message }, e.status);
      console.error("[route] unhandled", e instanceof Error ? e.message : e);
      return json({ error: "server_error" }, 500);
    }
  };
}
