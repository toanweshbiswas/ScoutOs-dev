// One-off: copies an account's data from the embedded database (.pglite) into the Supabase project in
// DATABASE_URL, re-owning every row by the Supabase account with the same email. Sign in once with Supabase
// first so that account exists. Stop the server before running it: the embedded database allows one process.
//   pnpm --filter web db:copy-local                 lists the local accounts
//   pnpm --filter web db:copy-local you@gmail.com   copies that account
// Safe to re-run: rows that are already there are skipped.
import path from "node:path";
import postgres from "postgres";
import { PGlite } from "@electric-sql/pglite";

const email = process.argv[2]?.toLowerCase();
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
const local = await PGlite.create({ dataDir: path.join(process.cwd(), process.env.PGLITE_DIR || ".pglite") });
const remote = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });

try {
  const users = (await local.query("select id, email, created_at from auth.users order by created_at")).rows;
  if (!email) {
    console.log("Local accounts:");
    for (const u of users) console.log(`  ${u.email}  (since ${new Date(u.created_at).toISOString().slice(0, 10)})`);
    process.exit(0);
  }
  const from = users.find((u) => u.email?.toLowerCase() === email);
  if (!from) throw new Error(`no local account for ${email}`);
  const [to] = await remote`select id from auth.users where lower(email) = ${email}`;
  if (!to) throw new Error(`no Supabase account for ${email} yet: sign in once with Continue with Google, then re-run`);

  // Tables to copy, parents before children (foreign keys between public tables), from the Supabase schema.
  const fks = await remote`
    select c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent,
           (select a.attname from pg_attribute a where a.attrelid = c.conrelid and a.attnum = c.conkey[1]) as col
      from pg_constraint c join pg_namespace n on n.oid = c.connamespace
     where c.contype = 'f' and n.nspname = 'public' and c.confrelid::regclass::text not like 'auth.%'`;
  const tables = (await remote`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`)
    .map((r) => r.table_name)
    .filter((t) => !["schema_migrations", "desktop_sign_in_codes"].includes(t));
  const order = [];
  const visit = (t, seen = new Set()) => {
    if (order.includes(t) || seen.has(t)) return;
    seen.add(t);
    for (const { parent } of fks.filter((f) => f.child === t && f.parent !== t)) visit(parent, seen);
    order.push(t);
  };
  tables.forEach((t) => visit(t));

  let total = 0;
  await remote.begin(async (tx) => {
    for (const table of order) {
      const colInfo = await tx`select column_name, data_type, is_nullable from information_schema.columns
                                where table_schema = 'public' and table_name = ${table} and is_generated = 'NEVER'
                                order by ordinal_position`;
      const cols = colInfo.map((r) => r.column_name);
      // JSON columns go over as JSON. The embedded database returns JSON null and SQL NULL alike as null:
      // a NOT NULL column means it was JSON null.
      const json = colInfo.filter((r) => r.data_type === "json" || r.data_type === "jsonb").map((r) => [r.column_name, r.is_nullable === "NO"]);
      const exists = (await local.query("select to_regclass($1) is not null as ok", [table])).rows[0].ok;
      if (!exists) continue;
      const localCols = new Set((await local.query("select column_name from information_schema.columns where table_schema = 'public' and table_name = $1", [table])).rows.map((r) => r.column_name));
      const shared = cols.filter((c) => localCols.has(c));
      const owned = shared.includes("user_id");
      const rows = (await local.query(`select ${shared.map((c) => `"${c}"`).join(", ")} from "${table}"${owned ? " where user_id = $1" : ""}`, owned ? [from.id] : [])).rows;
      if (!rows.length) continue;
      // Self-references (e.g. a contact merged into another) are filled in after all the rows exist.
      const selfCols = fks.filter((f) => f.child === table && f.parent === table).map((f) => f.col);
      const jsonNulls = [];
      const batch = rows.map((r) => {
        const row = owned ? { ...r, user_id: to.id } : { ...r };
        for (const c of selfCols) row[c] = null;
        for (const [c, notNull] of json) {
          if (!(c in row) || (row[c] === null && !notNull)) continue;
          // postgres.js can't send a JSON null (it becomes SQL NULL): insert 0, then set it below.
          if (row[c] === null) jsonNulls.push([row.id, c]);
          row[c] = tx.json(row[c] ?? 0);
        }
        return row;
      });
      let n = 0;
      for (let i = 0; i < batch.length; i += 500) {
        n += (await tx`insert into ${tx(table)} ${tx(batch.slice(i, i + 500), shared)} on conflict do nothing`).count;
      }
      for (const [id, c] of jsonNulls) await tx.unsafe(`update "${table}" set "${c}" = 'null'::jsonb where id = $1`, [id]);
      for (const c of selfCols) {
        for (const r of rows.filter((r) => r[c] != null)) await tx`update ${tx(table)} set ${tx(c)} = ${r[c]} where id = ${r.id}`;
      }
      total += n;
      console.log(`${table}: ${n} of ${rows.length} copied`);
    }
  });
  console.log(`done: ${total} rows copied to ${email}'s Supabase account`);
} finally {
  await remote.end();
  await local.close();
}
