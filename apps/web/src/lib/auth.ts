import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { createRemoteJWKSet, jwtVerify, SignJWT, type JWTPayload } from "jose";
import { db, one } from "./db";
import { env } from "./env";
import { HttpError } from "./http";
import { ensureLinkedInAccount } from "./linkedin";

export const SESSION_COOKIE = "session";
let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

async function verify(token: string): Promise<string | null> {
  let payload: JWTPayload;
  try {
    const e = env();
    if (e.SUPABASE_JWKS_URL) {
      jwks ??= createRemoteJWKSet(new URL(e.SUPABASE_JWKS_URL));
      ({ payload } = await jwtVerify(token, jwks, { issuer: e.SUPABASE_JWT_ISSUER, audience: "authenticated" }));
    } else if (e.AUTH_JWT_SECRET) {
      ({ payload } = await jwtVerify(token, new TextEncoder().encode(e.AUTH_JWT_SECRET), { audience: "authenticated" }));
    } else {
      return null;
    }
  } catch {
    return null;
  }
  return payload.sub ?? null;
}

// The signed-in user from the session cookie, or null. For route handlers that must not redirect.
export async function sessionUserId(): Promise<string | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return token ? verify(token) : null;
}

// Web pages and server actions: the signed-in user from the session cookie, or redirect to /login.
// A valid cookie for an account that no longer exists (a deleted user, another database) also goes to /login.
export const currentUser = cache(async (): Promise<{ userId: string }> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const userId = token ? await verify(token) : null;
  if (!userId || !(await one(await db(), "select 1 from auth.users where id = $1", [userId]))) redirect("/login");
  return { userId };
});

// Signs the 30-day session for a user (local accounts; Supabase issues its own in that setup).
export async function issueSessionToken(userId: string): Promise<string> {
  const secret = env().AUTH_JWT_SECRET;
  if (!secret) throw new Error("AUTH_JWT_SECRET is required to sign sessions");
  return new SignJWT({ role: "authenticated" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setAudience("authenticated")
    .setIssuedAt()
    .setExpirationTime("30d")
    .sign(new TextEncoder().encode(secret));
}

export const sessionCookie = (secure: boolean) => ({ httpOnly: true, sameSite: "lax" as const, secure, path: "/", maxAge: 30 * 24 * 3600 });

// ───────────── extension devices ─────────────

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

const ROTATION_GRACE = "1 hour";
// The extension renews its token once fewer than this many days are left.
export const RENEW_WITHIN_DAYS = 7;

const newToken = () => `mx_${randomBytes(24).toString("base64url")}`;

export interface ExtensionCredentials {
  token: string; // shown/handed over once; only its hash is stored
  deviceId: string;
  expiresAt: string;
}

export async function createExtensionToken(userId: string, label: string): Promise<ExtensionCredentials> {
  const token = newToken();
  const d = await db();
  // Tokens that never reached an extension are dead weight; a new pairing attempt replaces them.
  await d.query(
    `update extension_devices set revoked_at = now()
      where user_id = $1 and revoked_at is null
        and (last_seen_at is null or (label = $2 and last_seen_at < now() - interval '14 days'))`,
    [userId, label],
  );
  const row = (await one<{ id: string; expires_at: Date }>(
    d,
    `insert into extension_devices (user_id, token_hash, label, expires_at)
     values ($1, $2, $3, now() + ($4 || ' days')::interval) returning id, expires_at`,
    [userId, sha256(token), label, String(env().EXTENSION_TOKEN_TTL_DAYS)],
  ))!;
  await ensureLinkedInAccount(d, userId);
  return { token, deviceId: row.id, expiresAt: row.expires_at.toISOString() };
}

// Is this extension device already paired to this user with a token that isn't about to run out?
export async function extensionDeviceHealthy(userId: string, deviceId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/.test(deviceId)) return false;
  const d = await db();
  return Boolean(
    await one(
      d,
      `select 1 from extension_devices where id = $1 and user_id = $2 and revoked_at is null
          and expires_at > now() + ($3 || ' days')::interval`,
      [deviceId, userId, "1"],
    ),
  );
}

export interface ExtensionAuth {
  userId: string;
  deviceId: string;
  expiresAt: Date;
}

export async function requireExtension(req: Request): Promise<ExtensionAuth> {
  const h = req.headers.get("authorization") ?? "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!token) throw new HttpError(401, "unauthenticated");
  const hash = sha256(token);
  const d = await db();
  const row = await one<{ id: string; user_id: string; expires_at: Date }>(
    d,
    `update extension_devices set last_seen_at = now()
      where revoked_at is null
        and ((token_hash = $1 and expires_at > now()) or (prev_token_hash = $1 and prev_valid_until > now()))
      returning id, user_id, expires_at`,
    [hash],
  );
  if (!row) throw new HttpError(401, "invalid_token");
  return { userId: row.user_id, deviceId: row.id, expiresAt: row.expires_at };
}

// Swaps the device's token for a new one with a fresh 30 days. Same device id, so leased jobs stay valid;
// the old token keeps working for a short grace period in case the reply never reaches the extension.
export async function rotateExtensionToken(deviceId: string): Promise<{ token: string; expiresAt: string }> {
  const token = newToken();
  const d = await db();
  const row = (await one<{ expires_at: Date }>(
    d,
    `update extension_devices set prev_token_hash = token_hash, prev_valid_until = now() + $3::interval,
            token_hash = $2, expires_at = now() + ($4 || ' days')::interval, rotated_at = now()
      where id = $1 and revoked_at is null returning expires_at`,
    [deviceId, sha256(token), ROTATION_GRACE, String(env().EXTENSION_TOKEN_TTL_DAYS)],
  ))!;
  return { token, expiresAt: row.expires_at.toISOString() };
}
