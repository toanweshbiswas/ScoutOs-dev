import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Lets a second dev server (e.g. a mock-LinkedIn instance on another port) run from the same folder.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  transpilePackages: ["@mesh/core"],
  // PGlite ships WASM + data files; load it from node_modules at runtime instead of bundling.
  serverExternalPackages: ["@electric-sql/pglite"],
};

export default nextConfig;
