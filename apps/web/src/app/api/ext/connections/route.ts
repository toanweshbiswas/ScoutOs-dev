import { bustReadCache } from "@/lib/memo";
import { ConnectionsPage } from "@mesh/core";
import { requireExtension } from "@/lib/auth";
import { body, json, route } from "@/lib/http";
import { importConnectionsPage } from "@/lib/linkedin";

export const POST = route(async (req: Request) => {
  const { userId, deviceId } = await requireExtension(req);
  bustReadCache();
  return json(await importConnectionsPage(userId, deviceId, await body(req, ConnectionsPage)));
});
