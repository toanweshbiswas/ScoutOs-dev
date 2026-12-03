import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { jwtVerify, SignJWT } from "jose";
import { db, one } from "./db";
import { env } from "./env";
import { HttpError } from "./http";
import { ensureLinkedInAccount } from "./linkedin";

export const SESSION_COOKIE = "session";

// The session cookie is a signed token whose id (jti) is a row in user_sessions, so signing out revokes it on
// the server. Returns the session for a token that is signed, unexpired, not revoked, and whose account exists.
async function verify(token: string): Promise<{ userId: string; sessionId: string } | null> {
  const key = env().AUTH_JWT_SECRET;
  if (!key) return null;
  let sub: string | undefined, jti: string | undefined;
  try {
    ({ payload: { sub, jti } } = await jwtVerify(token, new TextEncoder().encode(key), { audience: "authenticated" }));
  } catch {
    return null;
  }
  if (!sub || !jti || !/^[0-9a-f-]{36}$/.test(jti)) return null;
  const d = await db();
  const row = await one<{ last_seen_at: Date | null }>(
    d,
    `select s.last_seen_at from user_sessions s join auth.users u on u.id = s.user_id
      where s.id = $1 and s.user_id = $2 and s.revoked_at is null and s.expires_at > now()`,
    [jti, sub],
  );
  if (!row) return null;
  // When it was last used, recorded at most every 10 minutes; never holds up the page.
  if (!row.last_seen_at || Date.now() - row.last_seen_at.getTime() > 600_000) {
    void d.query("update user_sessions set last_seen_at = now() where id = $1", [jti]).catch(() => {});
  }
  return { userId: sub, sessionId: jti };
}

const readSession = cache(async () => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return token ? verify(token) : null;
});

// The signed-in user from the session cookie, or null. For route handlers that must not redirect.
export async function sessionUserId(): Promise<string | null> {
  return (await readSession())?.userId ?? null;
}

// Web pages and server actions: the signed-in user from the session cookie, or redirect to /login.
// A revoked or expired session, or one for an account that no longer exists, also goes to /login.
export const currentUser = cache(async (): Promise<{ userId: string }> => {
  const s = await readSession();
  if (!s) redirect("/login");
  return { userId: s.userId };
});

// Starts a 30-day session for a user and returns the signed token for the session cookie.
export async function issueSessionToken(userId: string, client: "web" | "desktop" = "web"): Promise<string> {
  const secret = env().AUTH_JWT_SECRET;
  if (!secret) throw new Error("AUTH_JWT_SECRET is required to sign sessions");
  const row = (await one<{ id: string }>(
    await db(),
    "insert into user_sessions (user_id, expires_at, client) values ($1, now() + interval '30 days', $2) returning id",
    [userId, client],
  ))!;
  return new SignJWT({ role: "authenticated" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setJti(row.id)
    .setAudience("authenticated")
    .setIssuedAt()
    .setExpirationTime("30d")
    .sign(new TextEncoder().encode(secret));
}

// Signs out this browser: revokes its session on the server and deletes the cookie.
export async function endSession(): Promise<void> {
  const jar = await cookies();
  const s = await readSession();
  if (s) await (await db()).query("update user_sessions set revoked_at = now() where id = $1 and revoked_at is null", [s.sessionId]);
  jar.delete(SESSION_COOKIE);
}

// Signs out every browser and the Mac app for this user, and unpairs every sync device (Mac app, extension);
// they pair again on their own the next time you sign in there.
export async function endAllSessions(userId: string): Promise<void> {
  const d = await db();
  await d.query("update user_sessions set revoked_at = now() where user_id = $1 and revoked_at is null", [userId]);
  await d.query("update extension_devices set revoked_at = now() where user_id = $1 and revoked_at is null", [userId]);
  (await cookies()).delete(SESSION_COOKIE);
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
  kind: string; // 'desktop' | 'extension' | 'vm' — flag-routing treats the VM (datacenter IP) differently
}

export async function requireExtension(req: Request): Promise<ExtensionAuth> {
  const h = req.headers.get("authorization") ?? "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!token) throw new HttpError(401, "unauthenticated");
  const hash = sha256(token);
  const d = await db();
  const row = await one<{ id: string; user_id: string; expires_at: Date; kind: string }>(
    d,
    `update extension_devices set last_seen_at = now()
      where revoked_at is null
        and ((token_hash = $1 and expires_at > now()) or (prev_token_hash = $1 and prev_valid_until > now()))
      returning id, user_id, expires_at, kind`,
    [hash],
  );
  if (!row) throw new HttpError(401, "invalid_token");
  return { userId: row.user_id, deviceId: row.id, expiresAt: row.expires_at, kind: row.kind };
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
