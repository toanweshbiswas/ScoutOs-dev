// One-off: moves the profile photos saved on this Mac (AVATAR_DIR, default .avatars) into the private Supabase
// Storage bucket "avatars", shrunk to 200px (macOS `sips`), so a hosted server can show them.
// Only photos the database refers to are uploaded; file names (content hashes) stay the same.
// Safe to re-run: photos already in the bucket are skipped.
//   pnpm --filter web avatars:upload
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";

const run = promisify(execFile);
const { SUPABASE_URL, SUPABASE_SECRET_KEY, DATABASE_URL } = process.env;
if (!SUPABASE_URL || !SUPABASE_SECRET_KEY || !DATABASE_URL) throw new Error("needs SUPABASE_URL, SUPABASE_SECRET_KEY and DATABASE_URL");
const src = path.resolve(process.env.AVATAR_DIR || ".avatars");
const sb = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
const sql = postgres(DATABASE_URL, { max: 1, prepare: false });
const tmp = await mkdtemp(path.join(tmpdir(), "avatars-"));
const TYPES = { jpeg: "image/jpeg", jpg: "image/jpeg", png: "image/png", webp: "image/webp", svg: "image/svg+xml" };

try {
  const { data: buckets } = await sb.storage.listBuckets();
  if (!buckets?.some((b) => b.name === "avatars")) {
    const { error } = await sb.storage.createBucket("avatars", { public: false, fileSizeLimit: "2MB", allowedMimeTypes: Object.values(TYPES) });
    if (error) throw new Error(`create bucket: ${error.message}`);
    console.log("created private bucket: avatars");
  }
  const files = [...new Set((await sql`select storage_path from avatars`).map((r) => path.basename(r.storage_path)))];
  let up = 0, skipped = 0, missing = 0, before = 0, after = 0;
  const queue = [...files];
  const worker = async () => {
    for (let f; (f = queue.shift()); ) {
      const from = path.join(src, f);
      const size = await stat(from).then((s) => s.size).catch(() => null);
      if (size === null) { missing++; continue; }
      const ext = path.extname(f).slice(1).toLowerCase();
      let file = from;
      if (ext !== "svg") {
        file = path.join(tmp, f);
        await run("sips", ["-Z", "200", from, "--out", file]);
      }
      const bytes = await readFile(file);
      const { error } = await sb.storage.from("avatars").upload(f, bytes, { contentType: TYPES[ext] ?? "application/octet-stream", upsert: false });
      if (error && !/exists|Duplicate/i.test(error.message)) throw new Error(`${f}: ${error.message}`);
      if (error) skipped++;
      else { up++; before += size; after += bytes.length; }
      if ((up + skipped) % 250 === 0) console.log(`  ${up + skipped} of ${files.length}…`);
      if (file !== from) await rm(file);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  const mb = (n) => (n / 1048576).toFixed(1) + " MB";
  console.log(`uploaded ${up}, already there ${skipped}, missing on disk ${missing}; ${mb(before)} on disk -> ${mb(after)} uploaded`);
} finally {
  await sql.end();
  await rm(tmp, { recursive: true, force: true });
}
