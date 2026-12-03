import { bustReadCache } from "@/lib/memo";
import { ConnectionsPage } from "@mesh/core";
import { requireExtension } from "@/lib/auth";
import { body, json, route } from "@/lib/http";
import { importConnectionsPage } from "@/lib/linkedin";

export const POST = route(async (req: Request) => {
  const { userId, deviceId, kind } = await requireExtension(req);
  bustReadCache();
  return json(await importConnectionsPage(userId, deviceId, await body(req, ConnectionsPage), kind === "vm"));
});

// Where the host allows it (Vercel), give a sync upload up to a minute instead of the default.
export const maxDuration = 60;
