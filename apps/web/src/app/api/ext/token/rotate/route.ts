import { requireExtension, rotateExtensionToken } from "@/lib/auth";
import { json, route } from "@/lib/http";

// The extension calls this when its token has fewer than RENEW_WITHIN_DAYS left.
export const POST = route(async (req: Request) => {
  const { deviceId } = await requireExtension(req);
  return json(await rotateExtensionToken(deviceId));
});
