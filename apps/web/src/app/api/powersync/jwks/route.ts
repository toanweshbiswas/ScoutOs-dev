import { NextResponse } from "next/server";
import { powerSyncConfigured, powerSyncJwks } from "@/lib/powersync";

// Public key PowerSync uses to check the tokens this server issues (configured as the JWKS URI in PowerSync).
export async function GET() {
  if (!powerSyncConfigured()) return NextResponse.json({ error: "powersync_not_configured" }, { status: 404 });
  return NextResponse.json(await powerSyncJwks(), { headers: { "cache-control": "public, max-age=300" } });
}
