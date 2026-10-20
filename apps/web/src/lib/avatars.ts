import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { db, one, type Db } from "./db";
import { env, mockVoyager } from "./env";

// Re-hosts a profile photo so it outlives LinkedIn's expiring CDN links (Mesh: POST /uploads/avatar/from-url).
// Stored in the private Supabase Storage bucket "avatars" when SUPABASE_SECRET_KEY is set (any hosted
// server, whose disk doesn't last), otherwise on local disk in AVATAR_DIR. Files are named by content hash.
export const AVATAR_BUCKET = "avatars";
let storage: SupabaseClient | undefined;
function bucket() {
  const e = env();
  if (!e.SUPABASE_URL || !e.SUPABASE_SECRET_KEY) return null;
  storage ??= createClient(e.SUPABASE_URL, e.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  return storage.storage.from(AVATAR_BUCKET);
}

async function writeBlob(file: string, bytes: Buffer, type: string) {
  const b = bucket();
  if (!b) {
    await mkdir(dir(), { recursive: true });
    return writeFile(path.join(dir(), file), bytes);
  }
  const { error } = await b.upload(file, bytes, { contentType: type, upsert: true });
  if (error) throw new Error(`storage upload: ${error.message}`);
}

async function readBlob(file: string): Promise<Buffer | null> {
  const b = bucket();
  if (!b) return readFile(path.join(dir(), file)).catch(() => null);
  const { data, error } = await b.download(file);
  return error || !data ? null : Buffer.from(await data.arrayBuffer());
}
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
    await writeBlob(file, img.bytes, img.type);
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
  const bytes = await readBlob(path.basename(row.storage_path));
  return bytes ? { bytes, type } : null;
}
