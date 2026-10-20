// Bundles the Electron main process and the window preload into dist/ (CommonJS, electron external).
import { build } from "esbuild";

// The web app the window opens. Baked in at build time; MESH_APP_URL at run time still overrides it.
const appUrl = new URL(process.env.MESH_APP_URL ?? "http://localhost:3200").origin;
const common = { bundle: true, platform: "node", target: "node22", format: "cjs", external: ["electron"], sourcemap: "inline", logLevel: "info" };
await build({ ...common, entryPoints: ["src/main.ts"], outfile: "dist/main.js", define: { __DEFAULT_APP_URL__: JSON.stringify(appUrl) } });
await build({ ...common, entryPoints: ["src/preload.ts"], outfile: "dist/preload.js" });
