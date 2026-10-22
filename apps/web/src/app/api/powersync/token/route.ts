import { NextResponse } from "next/server";
import { requireExtension, sessionUserId } from "@/lib/auth";
import { HttpError } from "@/lib/http";
import { powerSyncConfigured, powerSyncToken } from "@/lib/powersync";

// A PowerSync token for the signed-in user: from the browser's session cookie, or from the Mac app's device
// token (Authorization: Bearer). Never cached.
export async function GET(req: Request) {
  if (!powerSyncConfigured()) return NextResponse.json({ error: "powersync_not_configured" }, { status: 404 });
  let userId = await sessionUserId();
  if (!userId && req.headers.get("authorization")) {
    try {
      userId = (await requireExtension(req)).userId;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
    }
  }
  if (!userId) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  return NextResponse.json(await powerSyncToken(userId), { headers: { "cache-control": "no-store" } });
}
