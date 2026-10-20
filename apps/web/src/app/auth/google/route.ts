import { NextResponse } from "next/server";
import { env, googleConfigured } from "@/lib/env";
import { FLOW_COOKIE, startFlow } from "@/lib/google";

// "Continue with Google": remembers this attempt in a short-lived signed cookie and sends you to Google.
// ?intent=signup|login only changes where errors land; ?desktop=<challenge> is added by the Mac app.
export async function GET(req: Request) {
  const base = env().APP_BASE_URL;
  const q = new URL(req.url).searchParams;
  if (!googleConfigured()) return NextResponse.redirect(`${base}/login?error=setup`);
  const { url, cookie } = await startFlow({ next: q.get("next"), intent: q.get("intent"), desktop: q.get("desktop") });
  const res = NextResponse.redirect(url);
  res.cookies.set(FLOW_COOKIE, cookie, { httpOnly: true, sameSite: "lax", secure: base.startsWith("https://"), path: "/auth", maxAge: 600 });
  return res;
}
