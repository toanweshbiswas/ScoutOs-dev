import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, SignJWT } from "jose";
import { db, one } from "./db";
import { env, isProd } from "./env";

// Sign in with Google (OpenID Connect, authorization code + PKCE). The first sign-in creates the account;
// an existing account with the same verified email is linked instead of duplicated.

const GOOGLE = {
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  jwks: "https://www.googleapis.com/oauth2/v3/certs",
  issuers: ["https://accounts.google.com", "accounts.google.com"],
};

// Development tests point at a stand-in provider; a production server always talks to Google.
function endpoints() {
  const base = env().GOOGLE_OIDC_TEST_BASE;
  if (base && !isProd()) return { authorize: `${base}/authorize`, token: `${base}/token`, jwks: `${base}/jwks`, issuers: [base] };
  return GOOGLE;
}

export const redirectUri = () => `${env().APP_BASE_URL}/auth/google/callback`;
export const FLOW_COOKIE = "g_oauth";
const b64url = (b: Buffer) => b.toString("base64url");
export const sha256b64 = (s: string) => b64url(createHash("sha256").update(s).digest());
const secret = () => new TextEncoder().encode(env().AUTH_JWT_SECRET ?? "");

export interface Flow {
  state: string;
  nonce: string;
  verifier: string;
  next: string;
  intent: "login" | "signup";
  desktop: string | null; // the Mac app's challenge when it started this sign-in
}

// Only same-site paths after sign-in: never an open redirect.
export const safeNext = (n: string | null | undefined) => (n && /^\/(?!\/)[\w\-/?=&%.#]*$/.test(n) && !n.startsWith("/auth/") ? n : "/");

export async function startFlow(opts: { next: string | null; intent: string | null; desktop: string | null }): Promise<{ url: string; cookie: string }> {
  const flow: Flow = {
    state: b64url(randomBytes(16)),
    nonce: b64url(randomBytes(16)),
    verifier: b64url(randomBytes(32)),
    next: safeNext(opts.next),
    intent: opts.intent === "signup" ? "signup" : "login",
    desktop: opts.desktop && /^[\w-]{43}$/.test(opts.desktop) ? opts.desktop : null,
  };
  const cookie = await new SignJWT({ ...flow }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("10m").sign(secret());
  const q = new URLSearchParams({
    client_id: env().GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: "openid email profile",
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: sha256b64(flow.verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return { url: `${endpoints().authorize}?${q}`, cookie };
}

export async function readFlow(cookie: string | undefined): Promise<Flow | null> {
  if (!cookie) return null;
  try {
    const { payload } = await jwtVerify(cookie, secret());
    return payload as unknown as Flow;
  } catch {
    return null;
  }
}

export interface GoogleUser {
  sub: string;
  email: string;
  name: string | null;
  picture: string | null;
}

let jwks: { url: string; set: ReturnType<typeof createRemoteJWKSet> } | undefined;

export class SignInError extends Error {
  constructor(public code: "denied" | "expired" | "unverified" | "not_allowed" | "failed") {
    super(code);
  }
}

// Swaps the code for tokens and verifies the ID token: signature, issuer, audience, nonce, verified email.
export async function finishFlow(flow: Flow, code: string): Promise<GoogleUser> {
  const ep = endpoints();
  const r = await fetch(ep.token, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env().GOOGLE_CLIENT_ID!,
      client_secret: env().GOOGLE_CLIENT_SECRET!,
      redirect_uri: redirectUri(),
      grant_type: "authorization_code",
      code_verifier: flow.verifier,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new SignInError("failed");
  const { id_token } = (await r.json()) as { id_token?: string };
  if (!id_token) throw new SignInError("failed");
  if (jwks?.url !== ep.jwks) jwks = { url: ep.jwks, set: createRemoteJWKSet(new URL(ep.jwks)) };
  const { payload } = await jwtVerify(id_token, jwks.set, { issuer: ep.issuers, audience: env().GOOGLE_CLIENT_ID! }).catch(() => {
    throw new SignInError("failed");
  });
  if (payload.nonce !== flow.nonce) throw new SignInError("failed");
  const email = typeof payload.email === "string" ? payload.email.toLowerCase() : null;
  if (!email || payload.email_verified !== true) throw new SignInError("unverified");
  if (!allowed(email)) throw new SignInError("not_allowed");
  return {
    sub: String(payload.sub),
    email,
    name: typeof payload.name === "string" ? payload.name : null,
    picture: typeof payload.picture === "string" ? payload.picture : null,
  };
}

function allowed(email: string): boolean {
  const list = env().ALLOWED_EMAILS?.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!list?.length) return true;
  return list.some((a) => (a.startsWith("@") ? email.endsWith(a) : email === a));
}

// The account for this Google user: by Google id, else by email (links an existing account), else new.
export async function accountFor(g: GoogleUser): Promise<{ userId: string; created: boolean }> {
  const d = await db();
  return d.tx(async (t) => {
    const meta = JSON.stringify({ name: g.name, avatar_url: g.picture });
    const linked = await one<{ user_id: string }>(t, "select user_id from user_identities where provider = 'google' and subject = $1", [g.sub]);
    if (linked) {
      await t.query("update user_identities set last_sign_in_at = now(), email = $2 where provider = 'google' and subject = $1", [g.sub, g.email]);
      return { userId: linked.user_id, created: false };
    }
    const existing = await one<{ id: string }>(t, "select id from auth.users where lower(email) = $1 order by created_at limit 1", [g.email]);
    const userId =
      existing?.id ??
      (await one<{ id: string }>(t, "insert into auth.users (email, raw_user_meta_data) values ($1, $2::jsonb) returning id", [g.email, meta]))!.id;
    await t.query("insert into user_identities (provider, subject, user_id, email) values ('google', $1, $2, $3)", [g.sub, userId, g.email]);
    return { userId, created: !existing };
  });
}

// ───────────── Mac app handoff ─────────────

export async function createDesktopCode(userId: string, challenge: string): Promise<string> {
  const code = b64url(randomBytes(32));
  const d = await db();
  await d.query("delete from desktop_sign_in_codes where expires_at < now() - interval '1 day'");
  await d.query(
    "insert into desktop_sign_in_codes (code_hash, user_id, challenge, expires_at) values ($1, $2, $3, now() + interval '3 minutes')",
    [sha256b64(code), userId, challenge],
  );
  return code;
}

// One use, three minutes, and only with the verifier the app made for this sign-in.
export async function redeemDesktopCode(code: string, verifier: string): Promise<string | null> {
  const d = await db();
  const row = await one<{ user_id: string }>(
    d,
    `update desktop_sign_in_codes set used_at = now()
      where code_hash = $1 and challenge = $2 and used_at is null and expires_at > now()
      returning user_id`,
    [sha256b64(code), sha256b64(verifier)],
  );
  return row?.user_id ?? null;
}
