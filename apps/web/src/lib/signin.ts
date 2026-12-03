import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { jwtVerify, SignJWT } from "jose";
import { signInAllowed } from "./admin";
import { db, one } from "./db";
import { env, googleAuthConfigured, supabaseConfigured } from "./env";
import { buildAuthUrl, exchangeCode, newState, newVerifier, upsertUser } from "./google-auth";

// Sign in through Supabase Auth (Google today; Apple once it's set up in Supabase). Supabase owns the accounts
// (auth.users in the Supabase database), so the first sign-in is the sign-up. After Supabase confirms who you
// are, the app issues its own 30-day session (lib/auth.ts), which the Mac app and the extension pairing reuse.

export const PROVIDERS = ["google"] as const;
export type Provider = (typeof PROVIDERS)[number];

export const FLOW_COOKIE = "signin_flow";
const b64url = (b: Buffer) => b.toString("base64url");
export const sha256b64 = (s: string) => b64url(createHash("sha256").update(s).digest());
const secret = () => new TextEncoder().encode(env().AUTH_JWT_SECRET ?? "");

// Supabase's server client, keeping its PKCE verifier in this request's cookies.
export async function supabase() {
  const jar = await cookies();
  const e = env();
  return createServerClient(e.SUPABASE_URL!, e.SUPABASE_PUBLISHABLE_KEY!, {
    auth: { flowType: "pkce", autoRefreshToken: false, persistSession: true },
    cookies: {
      getAll: () => jar.getAll(),
      setAll: (list) => list.forEach(({ name, value, options }) => jar.set(name, value, { ...options, path: "/" })),
    },
  });
}

// Supabase keeps its own session in sb-* cookies; the app only needs it long enough to learn who you are.
export async function clearSupabaseCookies() {
  const jar = await cookies();
  for (const c of jar.getAll()) if (c.name.startsWith("sb-")) jar.delete({ name: c.name, path: "/" });
}

// What this sign-in attempt is for, kept in a short-lived signed cookie across the trip to the provider.
export interface Flow {
  next: string;
  intent: "login" | "signup";
  desktop: string | null; // the Mac app's challenge when it started this sign-in
  v: string | null; // direct Google OAuth: the PKCE code_verifier (never sent to Google)
  s: string | null; // direct Google OAuth: the CSRF state echoed back on the callback
}

// Only same-site paths after sign-in: never an open redirect.
export const safeNext = (n: string | null | undefined) => (n && /^\/(?!\/)[\w\-/?=&%.#]*$/.test(n) && !n.startsWith("/auth/") ? n : "/");

export async function flowCookie(opts: { next: string | null; intent: string | null; desktop: string | null; verifier?: string | null; state?: string | null }): Promise<string> {
  const flow: Flow = {
    next: safeNext(opts.next),
    intent: opts.intent === "signup" ? "signup" : "login",
    desktop: opts.desktop && /^[\w-]{43}$/.test(opts.desktop) ? opts.desktop : null,
    v: opts.verifier ?? null,
    s: opts.state ?? null,
  };
  return new SignJWT({ ...flow }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("10m").sign(secret());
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

// /auth/<provider>: remembers this attempt and sends you to the provider. Uses direct Google OAuth when it's
// configured, otherwise Supabase. ?intent=signup|login only changes where errors land; ?desktop=<challenge> is
// added by the Mac app.
export async function startSignIn(provider: Provider, req: Request): Promise<Response> {
  const base = env().APP_BASE_URL;
  const q = new URL(req.url).searchParams;
  const redirectUri = `${base}/auth/callback`;
  let url: string;
  let verifier: string | null = null;
  let state: string | null = null;

  if (googleAuthConfigured() && provider === "google") {
    verifier = newVerifier();
    state = newState();
    url = buildAuthUrl({ redirectUri, state, verifier });
  } else if (supabaseConfigured()) {
    const { data, error } = await (await supabase()).auth.signInWithOAuth({
      provider,
      options: { redirectTo: redirectUri, skipBrowserRedirect: true, queryParams: { prompt: "select_account" } },
    });
    if (error || !data.url) {
      console.error("[auth] supabase sign-in start failed:", error?.message);
      return NextResponse.redirect(`${base}/login?error=failed`);
    }
    url = data.url;
  } else {
    return NextResponse.redirect(`${base}/login?error=setup`);
  }

  const flow = await flowCookie({ next: q.get("next"), intent: q.get("intent"), desktop: q.get("desktop"), verifier, state });
  (await cookies()).set(FLOW_COOKIE, flow, { httpOnly: true, sameSite: "lax", secure: base.startsWith("https://"), path: "/auth", maxAge: 600 });
  return NextResponse.redirect(url);
}

export class SignInError extends Error {
  constructor(public code: "denied" | "expired" | "unverified" | "not_allowed" | "suspended" | "failed") {
    super(code);
  }
}

// Trades the code the provider sent back for the signed-in user. Returns their id in auth.users.
// `flow` carries the PKCE verifier for the direct-Google path (ignored by the Supabase path).
export async function finishSignIn(code: string, flow: Flow): Promise<{ userId: string; created: boolean }> {
  if (googleAuthConfigured()) {
    let profile: Awaited<ReturnType<typeof exchangeCode>>;
    try {
      profile = await exchangeCode({ code, verifier: flow.v ?? "", redirectUri: `${env().APP_BASE_URL}/auth/callback` });
    } catch (e) {
      console.error("[auth] google code exchange failed:", e instanceof Error ? e.message : e);
      throw new SignInError("failed");
    }
    if (!profile.emailVerified) throw new SignInError("unverified");
    const { userId, created } = await upsertUser(profile);
    const verdict = await signInAllowed(userId, profile.email);
    if (verdict !== "ok") {
      if (created) await (await db()).query("delete from auth.users where id = $1", [userId]).catch(() => {});
      throw new SignInError(verdict);
    }
    return { userId, created };
  }

  const sb = await supabase();
  const { data, error } = await sb.auth.exchangeCodeForSession(code);
  await clearSupabaseCookies();
  if (error || !data.user) {
    if (error) console.error("[auth] supabase code exchange failed:", error.message);
    throw new SignInError(error?.code === "flow_state_not_found" || error?.code === "flow_state_expired" ? "expired" : "failed");
  }
  const u = data.user;
  const email = u.email?.toLowerCase();
  if (!email || !u.email_confirmed_at) throw new SignInError("unverified");
  // Supabase sets created_at and last_sign_in_at together on the very first sign-in.
  const created = Boolean(u.last_sign_in_at && Math.abs(Date.parse(u.last_sign_in_at) - Date.parse(u.created_at)) < 10_000);
  const verdict = await signInAllowed(u.id, email);
  if (verdict !== "ok") {
    // Supabase already created the account; a sign-up that isn't allowed shouldn't leave an empty one behind.
    if (created) await (await db()).query("delete from auth.users where id = $1", [u.id]).catch(() => {});
    throw new SignInError(verdict);
  }
  return { userId: u.id, created };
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
