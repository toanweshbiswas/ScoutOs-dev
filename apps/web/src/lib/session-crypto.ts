import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { env } from "./env";

// AES-256-GCM for users' LinkedIn session cookies at rest. The stored blob is iv(12) || authTag(16) ||
// ciphertext. The 32-byte key is derived (SHA-256) from LINKEDIN_COOKIE_KEY in the environment and never
// touches the database — so a DB dump/backup leak can't decrypt cookies without the server's key.

export const cookieCryptoConfigured = () => Boolean(env().LINKEDIN_COOKIE_KEY);

function key(): Buffer {
  const secret = env().LINKEDIN_COOKIE_KEY;
  if (!secret) throw new Error("LINKEDIN_COOKIE_KEY is not set");
  return createHash("sha256").update(secret).digest();
}

export function encryptCookie(plaintext: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]);
}

export function decryptCookie(blob: Buffer): string {
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const data = blob.subarray(28);
  const d = createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString("utf8");
}
