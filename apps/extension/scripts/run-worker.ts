// Runs the extension's real worker loop from Node, against a running app (MOCK_VOYAGER=1 for fixtures).
//   MESH_TOKEN=mx_… MESH_APP=http://localhost:3200 node scripts/run-worker.ts
import { pair, tick, type Deps } from "@mesh/agent";

const mem = new Map<string, unknown>();
const deps: Deps = {
  store: { get: async (k) => mem.get(k) as never, set: async (k, v) => void (v === undefined ? mem.delete(k) : mem.set(k, v)) },
  cookie: async () => undefined, // no LinkedIn session in Node; the mock config doesn't require one
  fetch,
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  log: (...a) => console.log("  [worker]", ...a),
};

const token = process.env.MESH_TOKEN;
if (!token) throw new Error("MESH_TOKEN is required");
await pair(deps, { token, apiBase: process.env.MESH_APP ?? "http://localhost:3200" });
console.log(JSON.stringify(await tick(deps)));
