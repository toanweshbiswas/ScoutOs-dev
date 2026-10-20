// Applies db/migrations/*.sql to the Postgres in DATABASE_URL (the Supabase project), once each, in order,
// tracked in schema_migrations, like the embedded database does at startup (src/lib/db.ts).
// Run from apps/web: pnpm db:migrate
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
const dir = path.join(process.cwd(), "db", "migrations");
try {
  const [{ ok }] = await sql`select to_regclass('auth.users') is not null as ok`;
  if (!ok) throw new Error("auth.users is missing: DATABASE_URL should point at a Supabase project");
  await sql`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`;
  const done = new Set((await sql`select name from schema_migrations`).map((r) => r.name));
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    if (done.has(f)) continue;
    await sql.begin(async (t) => {
      await t.unsafe(await readFile(path.join(dir, f), "utf8"));
      await t`insert into schema_migrations (name) values (${f})`;
    });
    console.log("applied", f);
  }
  console.log(`up to date (${files.length} migrations)`);
} finally {
  await sql.end();
}
