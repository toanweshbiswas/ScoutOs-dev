import { createHash, createPublicKey } from "node:crypto";
import { exportJWK, importPKCS8, SignJWT, type JWK } from "jose";
import { env } from "./env";

// PowerSync (offline-first sync; docs/powersync.md) accepts a device once it shows a short-lived token signed by
// this server for the signed-in user. PowerSync checks the signature with the public key from
// /api/powersync/jwks, and the sync rules (powersync/sync-streams.yaml) give the token's subject only their rows.

export const powerSyncConfigured = () => Boolean(env().POWERSYNC_URL && env().POWERSYNC_PRIVATE_KEY);

let keys: Promise<{ privateKey: CryptoKey; jwk: JWK & { kid: string } }> | undefined;
function signingKeys() {
  keys ??= (async () => {
    const pem = Buffer.from(env().POWERSYNC_PRIVATE_KEY!, "base64").toString("utf8");
    const privateKey = await importPKCS8(pem, "RS256");
    const jwk = await exportJWK(createPublicKey(pem));
    // The key id is a hash of the public key, so a new key gets a new id and PowerSync picks the right one.
    const kid = createHash("sha256").update(`${jwk.n}.${jwk.e}`).digest("base64url").slice(0, 16);
    return { privateKey, jwk: { ...jwk, kid, alg: "RS256", use: "sig" } };
  })();
  return keys;
}

export async function powerSyncJwks(): Promise<{ keys: JWK[] }> {
  return { keys: [(await signingKeys()).jwk] };
}

// One hour; the PowerSync client asks for a new one before it runs out.
export async function powerSyncToken(userId: string): Promise<{ token: string; endpoint: string; expiresAt: string }> {
  const { privateKey, jwk } = await signingKeys();
  const expires = new Date(Date.now() + 60 * 60_000);
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
    .setSubject(userId)
    .setAudience(env().POWERSYNC_URL!)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expires.getTime() / 1000))
    .sign(privateKey);
  return { token, endpoint: env().POWERSYNC_URL!, expiresAt: expires.toISOString() };
}
