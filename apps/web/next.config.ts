import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Lets a second dev server (e.g. a mock-LinkedIn instance on another port) run from the same folder.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  transpilePackages: ["@mesh/core"],
  // PGlite ships WASM + data files; load it from node_modules at runtime instead of bundling.
  serverExternalPackages: ["@electric-sql/pglite"],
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
