import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { env, localMode } from "./env";

export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}

type Global = typeof globalThis & { __db?: Promise<Db> };
const g = globalThis as Global;

// The server connects as the table owner (service role), so RLS does not apply here:
// every query in src/lib/* filters by user_id itself.
export function db(): Promise<Db> {
  if (!g.__db) g.__db = env().DATABASE_URL ? openPostgres(env().DATABASE_URL!) : openPglite();
  return g.__db;
}

export async function one<T>(d: Db, sql: string, params?: unknown[]): Promise<T | undefined> {
  return (await d.query<T>(sql, params))[0];
}

// Supabase's session pooler (port 5432) gives every connection its own slot, at most 15 on the free plan, so a
// handful of busy Netlify functions plus this Mac filled it and pages failed with EMAXCONNSESSION. The
// transaction pooler (6543) shares server connections between clients and allows far more; the app needs
// nothing session-specific (no LISTEN, advisory locks or session settings; prepare is off). So a Supabase
// pooler URL on 5432 is switched to 6543, unless DATABASE_SESSION_MODE=1.
export function poolerUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.hostname.endsWith(".pooler.supabase.com") && (u.port === "5432" || u.port === "") && process.env.DATABASE_SESSION_MODE !== "1") {
      u.port = "6543";
      return u.toString();
    }
  } catch {}
  return url;
}

async function openPostgres(rawUrl: string): Promise<Db> {
  const url = poolerUrl(rawUrl);
  const { default: postgres } = await import("postgres");
  // Hosted (Netlify runs each request in a short-lived function, many at once) every instance must hold as few
  // connections as possible and let idle ones go, or Supabase's pooler runs out of clients. DATABASE_URL there
  // should be the transaction pooler (port 6543). A long-running server (this Mac) can keep a few open.
  const serverless = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NETLIFY || process.env.VERCEL);
  const sql = postgres(url, {
    max: Number(process.env.DATABASE_POOL_MAX) || (serverless ? 2 : 5),
    idle_timeout: serverless ? 5 : 30,
    max_lifetime: 60 * 10,
    prepare: false,
  });
  // Callers pass jsonb parameters as JSON text (JSON.stringify), which the embedded database parses. postgres.js
  // instead sees the jsonb type and JSON-encodes the text again, storing a JSON *string*. Casting through text
  // makes it send the text as is, so both databases store the same value.
  const jsonText = (q: string) => q.replace(/(\$\d+)::jsonb\b/g, "$1::text::jsonb");
  const wrap = (s: typeof sql): Db => ({
    query: (q, p = []) => s.unsafe(jsonText(q), p as never[]) as never,
    tx: (fn) => sql.begin((t) => fn(wrap(t as unknown as typeof sql))) as never,
  });
  return wrap(sql);
}

// Local development: real Postgres compiled to WASM, persisted under .pglite/.
// Runs the same migrations as production plus a small auth shim (Supabase provides `auth` in prod).
async function openPglite(): Promise<Db> {
  if (env().NODE_ENV === "production" && !localMode()) throw new Error("DATABASE_URL is required in production (or LOCAL_MODE=1 on localhost)");
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = await PGlite.create({ dataDir: path.join(process.cwd(), env().PGLITE_DIR) });

  await migrate(
    {
      exec: (sql) => pg.exec(sql).then(() => undefined),
      query: async (sql, p) => (await pg.query(sql, p)).rows as never,
    },
    true,
  );

  const wrap = (q: { query: typeof pg.query }): Db => ({
    query: async (s, p = []) => {
      const t = Date.now();
      const rows = (await q.query(s, p)).rows;
      const ms = Date.now() - t;
      if (process.env.DEBUG_SQL_MS && ms >= Number(process.env.DEBUG_SQL_MS)) console.log(`[sql ${ms}ms] ${s.replace(/\s+/g, " ").slice(0, 140)}`);
      return rows as never;
    },
    tx: (fn) => pg.transaction((t) => fn(wrap(t))) as never,
  });
  return wrap(pg);
}

type MigrationTarget = { exec(sql: string): Promise<void>; query<T>(sql: string, params?: unknown[]): Promise<T[]> };

// Applies db/migrations/*.sql in order, once each, tracked in schema_migrations.
export async function migrate(t: MigrationTarget, withLocalAuthShim: boolean) {
  const root = path.join(process.cwd(), "db");
  const [{ fresh }] = await t.query<{ fresh: boolean }>("select to_regclass('auth.users') is null as fresh");
  if (fresh && withLocalAuthShim) await t.exec(await readFile(path.join(root, "local-auth-shim.sql"), "utf8"));
  await t.exec("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
  const done = new Set((await t.query<{ name: string }>("select name from schema_migrations")).map((r) => r.name));
  const files = (await readdir(path.join(root, "migrations"))).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    if (done.has(f)) continue;
    await t.exec(await readFile(path.join(root, "migrations", f), "utf8"));
    await t.query("insert into schema_migrations (name) values ($1)", [f]);
  }
}
