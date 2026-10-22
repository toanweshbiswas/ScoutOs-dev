import { NextResponse } from "next/server";
import { sessionUserId } from "@/lib/auth";
import { applyUploads, type UploadOp } from "@/lib/upload";

// The Mac app's edits from its on-device copy (lib/upload.ts). Signed in by the window's session cookie; only
// accepted as JSON from this site's own pages, so another site can't send edits as the user.
export async function POST(req: Request) {
  const userId = await sessionUserId();
  if (!userId) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== req.headers.get("host") && new URL(origin).host !== req.headers.get("x-forwarded-host")) {
    return NextResponse.json({ error: "bad_origin" }, { status: 403 });
  }
  if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { ops?: UploadOp[] } | null;
  const ops = Array.isArray(body?.ops) ? body.ops : null;
  if (!ops || ops.length > 1000 || ops.some((o) => !o || typeof o.table !== "string" || typeof o.id !== "string" || !["PUT", "PATCH", "DELETE"].includes(o.op))) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  return NextResponse.json(await applyUploads(userId, ops), { headers: { "cache-control": "no-store" } });
}
