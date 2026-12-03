import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { db, one } from "./db";
import { env } from "./env";

// Direct Google OAuth (no Supabase). Used once GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET are set; otherwise the app
// falls back to Supabase Auth (lib/signin.ts). We run the OAuth 2.0 Authorization Code flow with PKCE ourselves:
//   1. send the user to Google's consent screen (buildAuthUrl)
//   2. Google redirects back to /auth/callback with a code
//   3. exchange the code for an id_token (exchangeCode), verify it against Google's JWKS (verifyIdToken)
//   4. upsert the user in auth.users and hand back to lib/signin.ts, which issues our own session.
// Accounts live in auth.users (same table the Supabase path and the local-auth-shim use), so nothing downstream
// changes — only how we learn who the user is.

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

export const googleConfigured = () => Boolean(env().GOOGLE_CLIENT_ID && env().GOOGLE_CLIENT_SECRET);

const b64url = (b: Buffer) => b.toString("base64url");
export const newVerifier = () => b64url(randomBytes(48)); // PKCE code_verifier (43–128 chars)
export const newState = () => b64url(randomBytes(24)); // CSRF state
const challengeOf = (verifier: string) => b64url(createHash("sha256").update(verifier).digest()); // S256

// The Google consent URL. `state` guards against CSRF; `verifier` is kept server-side (in the flow cookie) and
// only its S256 challenge is sent to Google.
export function buildAuthUrl(opts: { redirectUri: string; state: string; verifier: string }): string {
  const p = new URLSearchParams({
    client_id: env().GOOGLE_CLIENT_ID!,
    redirect_uri: opts.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    access_type: "online",
    prompt: "select_account",
    include_granted_scopes: "true",
    state: opts.state,
    code_challenge: challengeOf(opts.verifier),
    code_challenge_method: "S256",
  });
  return `${AUTH_ENDPOINT}?${p.toString()}`;
}

// Exchanges the authorization code for tokens, then verifies the id_token. Returns the verified Google profile.
export async function exchangeCode(opts: { code: string; verifier: string; redirectUri: string }): Promise<{
  email: string;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
  sub: string;
}> {
  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env().GOOGLE_CLIENT_ID!,
      client_secret: env().GOOGLE_CLIENT_SECRET!,
      code: opts.code,
      code_verifier: opts.verifier,
      grant_type: "authorization_code",
      redirect_uri: opts.redirectUri,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`google token exchange: HTTP ${res.status}`);
  const tok = (await res.json()) as { id_token?: string };
  if (!tok.id_token) throw new Error("google token exchange: no id_token");

  const { payload } = await jwtVerify(tok.id_token, JWKS, {
    issuer: GOOGLE_ISSUERS,
    audience: env().GOOGLE_CLIENT_ID!,
  });
  const email = typeof payload.email === "string" ? payload.email.toLowerCase() : null;
  if (!email || typeof payload.sub !== "string") throw new Error("google id_token missing email/sub");
  return {
    email,
    emailVerified: payload.email_verified === true || payload.email_verified === "true",
    name: typeof payload.name === "string" ? payload.name : null,
    picture: typeof payload.picture === "string" ? payload.picture : null,
    sub: payload.sub,
  };
}

// Finds or creates the user in auth.users by email. `created` is true on first sign-in (the sign-up).
export async function upsertUser(profile: { email: string; name: string | null; picture: string | null; sub: string }): Promise<{ userId: string; created: boolean }> {
  const d = await db();
  const meta = JSON.stringify({ name: profile.name, picture: profile.picture, google_sub: profile.sub, provider: "google" });
  const existing = await one<{ id: string }>(d, "select id from auth.users where lower(email) = $1", [profile.email]);
  if (existing) {
    await d.query("update auth.users set raw_user_meta_data = $2 where id = $1", [existing.id, meta]);
    return { userId: existing.id, created: false };
  }
  const row = await one<{ id: string }>(
    d,
    "insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id",
    [profile.email, meta],
  );
  return { userId: row!.id, created: true };
}
