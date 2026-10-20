import { NextResponse } from "next/server";
import { SESSION_COOKIE, issueSessionToken, sessionCookie } from "@/lib/auth";
import { env } from "@/lib/env";
import { redeemDesktopCode } from "@/lib/signin";

// The Mac app opens this inside its own window with the one-time code from sapienos:// and the verifier it
// kept for this sign-in, so the session cookie lands in the app's window.
export async function GET(req: Request) {
  const base = env().APP_BASE_URL;
  const q = new URL(req.url).searchParams;
  const code = q.get("code") ?? "";
  const verifier = q.get("verifier") ?? "";
  const userId = code && verifier ? await redeemDesktopCode(code, verifier) : null;
  if (!userId) return NextResponse.redirect(`${base}/login?error=expired`);
  const res = NextResponse.redirect(`${base}/`);
  res.cookies.set(SESSION_COOKIE, await issueSessionToken(userId, "desktop"), sessionCookie(base.startsWith("https://")));
  return res;
}
