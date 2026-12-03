import { NextResponse } from "next/server";
import { liveActivity, requireAdmin } from "@/lib/admin";

// Live "who's syncing now, on the app vs the VM" for the admin panel. Admin-only (requireAdmin 404s otherwise).
export async function GET() {
  await requireAdmin();
  return NextResponse.json({ rows: await liveActivity() }, { headers: { "cache-control": "no-store" } });
}
