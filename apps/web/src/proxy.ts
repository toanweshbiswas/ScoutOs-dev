import { NextResponse, type NextRequest } from "next/server";
import { drawsLocally, LOCAL_COOKIE } from "./lib/local-mode";
import { macRoute } from "./lib/mac-routes";

// Where the screens are drawn from the on-device copy (the Mac app, and a computer's browser once its copy is
// complete: lib/local-mode.ts), they're all served by one page (app/mac), so moving between them keeps that page
// and never waits on the server (components/nav.tsx).
export function proxy(req: NextRequest) {
  if (!req.cookies.get("session") || !drawsLocally(req.headers.get("user-agent") ?? "", req.cookies.get(LOCAL_COOKIE)?.value)) return;
  const u = req.nextUrl;
  if (!macRoute(u.pathname + u.search)) return;
  return NextResponse.rewrite(new URL(`/mac${u.pathname === "/" ? "" : u.pathname}${u.search}`, req.url));
}

export const config = { matcher: ["/", "/people/:path*", "/notes", "/search", "/groups/:path*"] };
