import { sessionUserId } from "./auth";
import { isProd, localMode, mockVoyager } from "./env";

// Gate for /api/dev/* routes. They never exist on a hosted production server (only in development or a
// localhost-only local install), and always act only on the signed-in user.
// `mockOnly` routes (fake data writers) additionally require the mock LinkedIn instance.
export async function devUser({ mockOnly }: { mockOnly: boolean }): Promise<string | Response> {
  if ((isProd() && !localMode()) || (mockOnly && !mockVoyager())) return new Response(null, { status: 404 });
  const userId = await sessionUserId();
  return userId ?? new Response(null, { status: 401 });
}
