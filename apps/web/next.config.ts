import type { NextConfig } from "next";

const nextConfig: NextConfig = {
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
