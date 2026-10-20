import { requireExtension } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { voyagerConfig } from "@/lib/linkedin";

export const GET = route(async (req: Request) => {
  await requireExtension(req);
  return json(voyagerConfig());
});
