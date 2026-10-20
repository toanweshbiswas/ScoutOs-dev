import { requireExtension } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { lease } from "@/lib/linkedin";

export const POST = route(async (req: Request) => {
  const { userId, deviceId } = await requireExtension(req);
  return json(await lease(userId, deviceId));
});
