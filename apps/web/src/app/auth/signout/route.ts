import { NextResponse } from "next/server";
import { endSession } from "@/lib/auth";
import { env } from "@/lib/env";

// Sign out without a page form: the Mac app's "Sign out of SapienOs" menu item posts here from its window.
// POST only, and the session cookie is SameSite=Lax, so another site can't sign you out.
export async function POST() {
  await endSession();
  return NextResponse.redirect(`${env().APP_BASE_URL}/login?signed_out=1`, 303);
}
