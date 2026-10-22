import { NextResponse, type NextRequest } from "next/server";
import { macRoute } from "./lib/mac-routes";

// In the Mac app's window, once signed in, the screens it draws from its on-device copy are all served by one
// page (app/mac), so moving between them keeps that page and never waits on the server (components/nav.tsx).
export function proxy(req: NextRequest) {
  if (!/Electron\//.test(req.headers.get("user-agent") ?? "") || !req.cookies.get("session")) return;
  const u = req.nextUrl;
  if (!macRoute(u.pathname + u.search)) return;
  return NextResponse.rewrite(new URL(`/mac${u.pathname === "/" ? "" : u.pathname}${u.search}`, req.url));
}

export const config = { matcher: ["/", "/people/:path*", "/notes", "/search", "/groups/:path*"] };
