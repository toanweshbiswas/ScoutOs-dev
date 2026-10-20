import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { db, one, type Db } from "./db";
import { env, mockVoyager } from "./env";

// Re-hosts a profile photo so it outlives LinkedIn's expiring CDN links (Mesh: POST /uploads/avatar/from-url).
// Local disk in development; swap writeBlob/readBlob for Supabase Storage in production.
const MAX_BYTES = 2 * 1024 * 1024;
const ALLOWED_HOSTS = [/\.licdn\.com$/i];

const dir = () => path.resolve(process.cwd(), env().AVATAR_DIR);

async function download(url: string): Promise<{ bytes: Buffer; type: string } | null> {
  const u = new URL(url);
  if (u.protocol !== "https:" || !ALLOWED_HOSTS.some((h) => h.test(u.hostname))) return null;
  const res = await fetch(u, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  const type = res.headers.get("content-type") ?? "";
  if (!res.ok || !/^image\/(jpeg|png|webp)$/.test(type)) return null;
  const bytes = Buffer.from(await res.arrayBuffer());
  return bytes.length <= MAX_BYTES ? { bytes, type } : null;
}

// Synthetic 1x1-ish SVG so the mock flow still exercises re-hosting without touching the network.
function mockAvatar(url: string) {
  const initials = path.basename(new URL(url).pathname).replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#5b6cff"/><text x="48" y="58" font-size="34" text-anchor="middle" fill="#fff" font-family="sans-serif">${initials}</text></svg>`;
  return { bytes: Buffer.from(svg), type: "image/svg+xml" };
}

// Returns the avatars row id, or null if the image couldn't be fetched. Never throws: a missing photo
// must not fail a profile refresh.
export async function rehostAvatar(userId: string, url: string): Promise<string | null> {
  try {
    const img = mockVoyager() ? mockAvatar(url) : await download(url);
    if (!img) return null;
    const hash = createHash("sha256").update(img.bytes).digest("hex");
    const ext = img.type === "image/svg+xml" ? "svg" : img.type.split("/")[1];
    const file = `${hash}.${ext}`;
    await mkdir(dir(), { recursive: true });
    await writeFile(path.join(dir(), file), img.bytes);
    const d = await db();
    const row = await one<{ id: string }>(
      d,
      `insert into avatars (user_id, content_hash, storage_path, source_url) values ($1, $2, $3, $4)
       on conflict (user_id, content_hash) do update set source_url = excluded.source_url returning id`,
      [userId, hash, file, url],
    );
    return row?.id ?? null;
  } catch (e) {
    console.warn("[avatars] re-host failed:", e instanceof Error ? e.message : e);
    return null;
  }
}

export async function readAvatar(d: Db, userId: string, id: string): Promise<{ bytes: Buffer; type: string } | null> {
  const row = await one<{ storage_path: string }>(d, "select storage_path from avatars where id = $1 and user_id = $2", [id, userId]);
  if (!row) return null;
  const ext = path.extname(row.storage_path).slice(1);
  const type = ext === "svg" ? "image/svg+xml" : `image/${ext}`;
  return { bytes: await readFile(path.join(dir(), path.basename(row.storage_path))), type };
}
