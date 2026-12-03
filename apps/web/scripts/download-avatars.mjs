// Migration: pulls the profile photos out of the private Supabase Storage bucket "avatars" onto local disk
// (AVATAR_DIR, default .avatars), so a self-hosted server (Oracle) can serve them from disk without Supabase.
// Only photos the database refers to are fetched; file names (content hashes) are kept.
// Safe to re-run: photos already on disk are skipped.
//   SUPABASE_URL=… SUPABASE_SECRET_KEY=… DATABASE_URL=… pnpm --filter web avatars:download
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";

const { SUPABASE_URL, SUPABASE_SECRET_KEY, DATABASE_URL } = process.env;
if (!SUPABASE_URL || !SUPABASE_SECRET_KEY || !DATABASE_URL) throw new Error("needs SUPABASE_URL, SUPABASE_SECRET_KEY and DATABASE_URL");
const dest = path.resolve(process.env.AVATAR_DIR || ".avatars");
const sb = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
const sql = postgres(DATABASE_URL, { max: 1, prepare: false });

try {
  await mkdir(dest, { recursive: true });
  const files = [...new Set((await sql`select storage_path from avatars`).map((r) => path.basename(r.storage_path)))];
  let got = 0, skipped = 0, missing = 0, bytes = 0;
  const queue = [...files];
  const worker = async () => {
    for (let f; (f = queue.shift()); ) {
      const to = path.join(dest, f);
      if (await stat(to).then(() => true).catch(() => false)) { skipped++; continue; } // already on disk
      const { data, error } = await sb.storage.from("avatars").download(f);
      if (error || !data) { missing++; continue; } // referenced but absent in the bucket
      const buf = Buffer.from(await data.arrayBuffer());
      await writeFile(to, buf);
      got++; bytes += buf.length;
      if ((got + skipped) % 250 === 0) console.log(`  ${got + skipped} of ${files.length}…`);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  const mb = (n) => (n / 1048576).toFixed(1) + " MB";
  console.log(`downloaded ${got} (${mb(bytes)}), already on disk ${skipped}, missing in bucket ${missing}; into ${dest}`);
} finally {
  await sql.end();
}
