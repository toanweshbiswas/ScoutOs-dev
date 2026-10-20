// Builds the Mac installer for the live site and publishes it as the latest GitHub release of the public
// releases repo, which https://sapienos-ai.netlify.app/download links to. The app's code stays in the private repo.
//   pnpm --filter desktop release            (bump "version" in apps/desktop/package.json first)
// Needs the GitHub CLI signed in as the releases repo's owner (`gh auth status`).
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

const REPO = process.env.DOWNLOADS_REPO || "toanweshbiswas/sapienos-releases";
const APP_URL = process.env.MESH_APP_URL || "https://sapienos-ai.netlify.app";
const FILE = "release/SapienOs-mac-arm64.dmg";
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const tag = `v${version}`;
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", ...opts });
const quiet = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"] }).toString();
  } catch {
    return null;
  }
};

// The repo has to exist (public) and this version must not be released yet.
if (quiet("gh", ["repo", "view", REPO, "--json", "name"]) === null) {
  console.log(`creating public repo ${REPO} for the installers`);
  run("gh", ["repo", "create", REPO, "--public", "--description", "SapienOs for Mac: installers. Download at " + APP_URL + "/download", "--add-readme"]);
}
if (quiet("gh", ["release", "view", tag, "--repo", REPO]) !== null) {
  console.error(`${tag} is already released. Bump "version" in apps/desktop/package.json, then run this again.`);
  process.exit(1);
}

console.log(`building SapienOs ${version} for ${APP_URL}`);
run("node", ["build.mjs"], { env: { ...process.env, MESH_APP_URL: APP_URL } });
// Without a GitHub token in its environment electron-builder doesn't try to set up its own publishing;
// the upload below is done with gh.
const buildEnv = { ...process.env };
delete buildEnv.GH_TOKEN;
delete buildEnv.GITHUB_TOKEN;
run("npx", ["electron-builder", "--mac", "dmg", "--arm64", "--publish", "never", "-c.dmg.artifactName=SapienOs-mac-arm64.dmg"], { env: buildEnv });
console.log(`built ${FILE} (${Math.round(statSync(FILE).size / 1048576)} MB)`);

run("gh", [
  "release", "create", tag, FILE,
  "--repo", REPO,
  "--title", `SapienOs ${version}`,
  "--notes", `SapienOs for Mac (Apple silicon). Install instructions: ${APP_URL}/download`,
  "--latest",
]);
console.log(`published ${tag}: ${APP_URL}/download now offers it`);
