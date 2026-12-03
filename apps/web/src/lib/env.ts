import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_BASE_URL: z.string().url().default("http://localhost:3200"),

  // Database: unset = embedded PGlite in .pglite/ (local dev only).
  DATABASE_URL: z.string().optional(),
  PGLITE_DIR: z.string().default(".pglite"),

  // Signs the app's own 30-day sessions (HS256), issued after Supabase confirms who you are.
  AUTH_JWT_SECRET: z.string().min(32).optional(),
  // Supabase Auth (sign-in with Google; Apple later). Needs DATABASE_URL pointing at the same project,
  // since the accounts live in its auth.users. The publishable (or legacy anon) key, not the secret one.
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_PUBLISHABLE_KEY: z.string().optional(),
  // Server-only secret key (sb_secret_…, or the legacy service_role key): profile photos go to Supabase
  // Storage when it's set, which a hosted server needs. Never sent to the browser.
  SUPABASE_SECRET_KEY: z.string().optional(),
  // Direct Google OAuth (replaces Supabase Auth once set). From a Google Cloud OAuth "Web application" client,
  // with redirect URI APP_BASE_URL + /auth/callback. The secret is server-only.
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  // Encrypts users' LinkedIn session cookies at rest (AES-256-GCM) so the VM runner can sync while the Mac is
  // offline. Any long random string; the 32-byte key is derived from it. Unset = VM cookie storage is off.
  LINKEDIN_COOKIE_KEY: z.string().min(16).optional(),
  // No-password sign-in for local development on the embedded database, when Supabase isn't set up.
  DEV_AUTH: z.enum(["0", "1"]).default("0"),
  // 1 = a single-user install on this computer: a production build that still uses the embedded database
  // and email-only dev sign-in. Refused unless APP_BASE_URL is localhost, so it can never face the internet.
  LOCAL_MODE: z.enum(["0", "1"]).default("0"),

  // 1 = point the extension at /api/dev/voyager fixtures instead of linkedin.com. Ignored in production.
  MOCK_VOYAGER: z.enum(["0", "1"]).default("0"),
  AVATAR_DIR: z.string().default(".avatars"),
  // Lifetime of extension tokens; the extension renews inside the last 7 days. Lower it to test renewal.
  EXTENSION_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  // 1 = the extension uploads raw LinkedIn responses to .captures/ for parser work. Ignored in production.
  CAPTURE_VOYAGER: z.enum(["0", "1"]).default("0"),

  // Optional: who may sign up, comma-separated emails or @domains. Unset = any verified account.
  ALLOWED_EMAILS: z.string().optional(),
  // PowerSync (offline-first sync, docs/powersync.md): the instance URL, and the RSA private key (PKCS8 PEM,
  // base64-encoded) that signs its tokens. Both unset = PowerSync off.
  POWERSYNC_URL: z.string().url().optional(),
  POWERSYNC_PRIVATE_KEY: z.string().optional(),
  // Who can open /admin: comma-separated emails. Unset = nobody.
  ADMIN_EMAILS: z.string().optional(),

  // Optional: answers on the Ask page with Claude instead of keyword matching. The question and a short
  // summary of the best-matching contacts (name, headline, roles, skills, location) are sent to Anthropic.
  ANTHROPIC_API_KEY: z.string().optional(),
  ASK_MODEL: z.string().default("claude-sonnet-5-5"),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;
export function env(): Env {
  if (!cached) {
    const e = schema.parse(process.env);
    if (e.LOCAL_MODE === "1" && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(e.APP_BASE_URL).hostname)) {
      throw new Error("LOCAL_MODE=1 is only allowed when APP_BASE_URL is localhost");
    }
    cached = e;
  }
  return cached;
}

export const isProd = () => env().NODE_ENV === "production";
export const mockVoyager = () => !isProd() && env().MOCK_VOYAGER === "1";
export const captureVoyager = () => !isProd() && env().CAPTURE_VOYAGER === "1";
export const localMode = () => env().LOCAL_MODE === "1";
export const supabaseConfigured = () => Boolean(env().SUPABASE_URL && env().SUPABASE_PUBLISHABLE_KEY && env().DATABASE_URL);
// Dev sign-in: development, or a localhost-only local install, and only while Supabase isn't set up.
export const googleAuthConfigured = () => Boolean(env().GOOGLE_CLIENT_ID && env().GOOGLE_CLIENT_SECRET);
export const devAuth = () => (!isProd() || localMode()) && env().DEV_AUTH === "1" && !supabaseConfigured() && !googleAuthConfigured();
