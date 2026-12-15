import { execSync } from "node:child_process";
import type { NextConfig } from "next";

// Version-skew protection. The desktop app is a long-lived shell that loads its whole UI live from this origin;
// a single-instance `next start` only ever serves the newest build, so after a redeploy the still-open app asks
// for chunks that no longer exist -> 404 -> ChunkLoadError -> the "This page couldn't load" error page.
// Setting deploymentId makes Next compare the client's deployment id against the server's (x-nextjs-deployment-id
// header) and do a hard reload instead of a client navigation on mismatch, so a stale app heals itself in one
// reload. The id must change per deploy and be identical between `next build` and `next start`: the git HEAD sha
// satisfies both since we build and start on the same checkout. NEXT_DEPLOYMENT_ID overrides it where git isn't
// available; if neither resolves, the feature is simply off (no breakage).
function resolveDeploymentId(): string | undefined {
  if (process.env.NEXT_DEPLOYMENT_ID) return process.env.NEXT_DEPLOYMENT_ID;
  try {
    return (
      execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] })
        .toString()
        .trim() || undefined
    );
  } catch {
    return undefined;
  }
}

const nextConfig: NextConfig = {
  deploymentId: resolveDeploymentId(),
  // Lets a second dev server (e.g. a mock-LinkedIn instance on another port) run from the same folder.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  transpilePackages: ["@mesh/core"],
  // Don't advertise the framework (and version) in a response header.
  poweredByHeader: false,
  // PGlite ships WASM + data files; load it from node_modules at runtime instead of bundling.
  serverExternalPackages: ["@electric-sql/pglite"],
  // Hardening headers on every response. Kept to the ones that can't break the app: HSTS (force HTTPS),
  // anti-clickjacking (the app is never meant to be embedded), no MIME sniffing, a tight referrer policy, and
  // powerful browser features switched off. A full Content-Security-Policy is a deliberate follow-up because it
  // needs per-release testing against the app's own inline/bootstrap scripts.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), interest-cohort=()" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        ],
      },
    ];
  },
  // The public address (APP_BASE_URL, e.g. sapienos-ai.netlify.app) may forward to the server that actually runs
  // the app (Vercel, in Singapore next to the database). Server actions check that a form was posted from this
  // site; allow the public address as well as the server's own.
  experimental: {
    serverActions: {
      allowedOrigins: [process.env.APP_BASE_URL ? new URL(process.env.APP_BASE_URL).host : "localhost:3200"],
    },
  },
};

export default nextConfig;
