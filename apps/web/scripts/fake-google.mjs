// A stand-in for Google's OpenID Connect endpoints, for testing sign-in on the mock instance only.
// GET /authorize redirects straight back with a code for the "current" test user (set with
// GET /set-user?email=…&verified=1&deny=0); POST /token checks the client secret and PKCE and returns a
// signed ID token; GET /jwks serves the public key. Never point a production server at this.
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

const PORT = Number(process.env.PORT ?? 3299);
const BASE = `http://localhost:${PORT}`;
const SECRET = process.env.FAKE_GOOGLE_SECRET ?? "test-secret";
const { publicKey, privateKey } = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "fake-1", alg: "RS256", use: "sig" };
let user = { email: "tester@example.test", verified: true, deny: false };
const codes = new Map();

const body = (req) => new Promise((ok) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => ok(b)); });
const json = (res, code, v) => (res.writeHead(code, { "content-type": "application/json" }), res.end(JSON.stringify(v)));

createServer(async (req, res) => {
  const u = new URL(req.url, BASE);
  if (u.pathname === "/set-user") {
    user = { email: u.searchParams.get("email") ?? user.email, verified: u.searchParams.get("verified") !== "0", deny: u.searchParams.get("deny") === "1" };
    return json(res, 200, user);
  }
  if (u.pathname === "/jwks") return json(res, 200, { keys: [jwk] });
  if (u.pathname === "/authorize") {
    const q = u.searchParams;
    const back = new URL(q.get("redirect_uri"));
    back.searchParams.set("state", q.get("state") ?? "");
    if (user.deny) back.searchParams.set("error", "access_denied");
    else {
      const code = randomBytes(16).toString("hex");
      codes.set(code, { ...user, nonce: q.get("nonce"), challenge: q.get("code_challenge"), client: q.get("client_id"), redirect: q.get("redirect_uri") });
      back.searchParams.set("code", code);
    }
    res.writeHead(302, { location: back.toString() });
    return res.end();
  }
  if (u.pathname === "/token" && req.method === "POST") {
    const p = new URLSearchParams(await body(req));
    const c = codes.get(p.get("code"));
    codes.delete(p.get("code"));
    const pkce = createHash("sha256").update(p.get("code_verifier") ?? "").digest("base64url");
    if (!c || p.get("client_secret") !== SECRET || p.get("client_id") !== c.client || p.get("redirect_uri") !== c.redirect || pkce !== c.challenge)
      return json(res, 400, { error: "invalid_grant" });
    const id_token = await new SignJWT({ email: c.email, email_verified: c.verified, nonce: c.nonce, name: c.email.split("@")[0], picture: null })
      .setProtectedHeader({ alg: "RS256", kid: "fake-1" })
      .setIssuer(BASE).setAudience(c.client).setSubject(createHash("sha256").update(c.email).digest("hex").slice(0, 21))
      .setIssuedAt().setExpirationTime("5m").sign(privateKey);
    return json(res, 200, { access_token: "x", token_type: "Bearer", expires_in: 300, id_token });
  }
  res.writeHead(404).end();
}).listen(PORT, () => console.log(`fake google on ${BASE}`));
