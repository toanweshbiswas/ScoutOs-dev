// Bundles the VM sync runner into dist/index.js (one self-contained Node ESM file).
import { build } from "esbuild";

const dev = process.env.NODE_ENV === "development";
await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/index.js",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  // Some bundled deps (e.g. postgres) use CommonJS require() internally; provide it in the ESM output.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  sourcemap: dev ? "inline" : false,
  minify: !dev,
  legalComments: "none",
  logLevel: "info",
});
