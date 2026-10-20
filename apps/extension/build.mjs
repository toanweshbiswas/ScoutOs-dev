// Bundles the extension into dist/. APP_ORIGINS (comma-separated) are the app sites it may pair with and
// talk to; the first one is the popup's default. Plain http is only accepted for localhost.
//   APP_ORIGINS=https://app.example.com pnpm build
//   APP_ORIGINS=https://app.example.com,http://localhost:3200 OUT_DIR=dist-both pnpm build
import { build } from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";

const origins = (process.env.APP_ORIGINS ?? process.env.APP_ORIGIN ?? "http://localhost:3200")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .map((raw) => {
    const u = new URL(raw);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) throw new Error(`refusing non-https app origin: ${raw}`);
    return u.origin;
  });
const origin = origins[0];
const out = process.env.OUT_DIR ?? "dist";
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const common = { bundle: true, target: "chrome120", minify: false, sourcemap: "inline", logLevel: "info" };
await build({ ...common, entryPoints: ["src/background.ts"], outfile: `${out}/background.js`, format: "esm" });
await build({ ...common, entryPoints: ["src/content.ts"], outfile: `${out}/content.js`, format: "iife" });
await build({ ...common, entryPoints: ["src/popup.ts"], outfile: `${out}/popup.js`, format: "iife", define: { __APP_ORIGIN__: JSON.stringify(origin) } });

const manifest = JSON.parse(await readFile("static/manifest.json", "utf8"));
manifest.host_permissions.push(...origins.map((o) => `${o}/*`));
manifest.content_scripts[0].matches = origins.map((o) => `${o}/*`);
await writeFile(`${out}/manifest.json`, JSON.stringify(manifest, null, 2));
await cp("static/popup.html", `${out}/popup.html`);
console.log(`built ${out}/ for ${origins.join(", ")}`);
