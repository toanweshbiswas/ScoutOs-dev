// Bundles the Electron main process and the window preload into dist/ (CommonJS, electron external).
import { build } from "esbuild";

// The web app the window opens. Baked in at build time; MESH_APP_URL at run time still overrides it.
const appUrl = new URL(process.env.MESH_APP_URL ?? "http://localhost:3200").origin;

// Shipped builds are minified with NO source map, so the installed app carries no readable original source
// (an inline source map would ship the full TypeScript inside the bundle). Local dev keeps a source map for
// debugging: `pnpm --filter desktop start` sets NODE_ENV=development.
const dev = process.env.NODE_ENV === "development";
const common = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  external: ["electron"],
  sourcemap: dev ? "inline" : false,
  minify: !dev,
  drop: dev ? [] : ["debugger"],
  legalComments: "none",
  logLevel: "info",
};

await build({ ...common, entryPoints: ["src/main.ts"], outfile: "dist/main.js", define: { __DEFAULT_APP_URL__: JSON.stringify(appUrl) } });
await build({ ...common, entryPoints: ["src/preload.ts"], outfile: "dist/preload.js" });
