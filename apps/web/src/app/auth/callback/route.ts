import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { SESSION_COOKIE, issueSessionToken, sessionCookie } from "@/lib/auth";
import { env, googleAuthConfigured } from "@/lib/env";
import { FLOW_COOKIE, SignInError, createDesktopCode, finishSignIn, readFlow } from "@/lib/signin";

// Supabase sends you back here after Google (or Apple). Logs in (the first time also creates the account),
// then either sets the session cookie or, for the Mac app, hands a one-time code back over sapienos://.
export async function GET(req: Request) {
  const base = env().APP_BASE_URL;
  const q = new URL(req.url).searchParams;
  const jar = await cookies();
  const flow = await readFlow(jar.get(FLOW_COOKIE)?.value);
  const back = (code: string) => {
    jar.delete({ name: FLOW_COOKIE, path: "/auth" });
    return NextResponse.redirect(`${base}/${flow?.intent === "signup" ? "signup" : "login"}?error=${code}`);
  };
  if (!flow) return back("expired");
  if (q.get("error") || !q.get("code")) return back("denied");
  // Direct Google OAuth: the state echoed back must match the one we stored (CSRF guard).
  if (googleAuthConfigured() && (!flow.s || q.get("state") !== flow.s)) return back("failed");

  let userId: string;
  let created: boolean;
  try {
    ({ userId, created } = await finishSignIn(q.get("code")!, flow));
  } catch (e) {
    if (!(e instanceof SignInError)) console.error("[auth] sign-in failed:", e instanceof Error ? e.message : e);
    return back(e instanceof SignInError ? e.code : "failed");
  }
  jar.delete({ name: FLOW_COOKIE, path: "/auth" });

  if (flow.desktop) {
    const code = await createDesktopCode(userId, flow.desktop);
    const link = `sapienos://auth?code=${encodeURIComponent(code)}`;
    return new NextResponse(desktopPage(link), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  }

  jar.set(SESSION_COOKIE, await issueSessionToken(userId), sessionCookie(base.startsWith("https://")));
  return NextResponse.redirect(`${base}${created ? "/?welcome=1" : flow.next}`);
}

const desktopPage = (link: string) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SapienOs</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0c0d;color:#fff;font:15px/1.5 -apple-system,system-ui,sans-serif}
a{display:inline-block;margin-top:14px;padding:8px 16px;border-radius:6px;background:#2686be;color:#fff;text-decoration:none;font-weight:600}p{color:#9a9b9c}</style>
<div style="text-align:center;padding:24px"><div style="font-size:18px;font-weight:600">You're signed in</div>
<p>Returning to the SapienOs app. You can close this tab.</p><a href="${link}">Open SapienOs</a></div>
<script>location.href=${JSON.stringify(link)}</script>`;
