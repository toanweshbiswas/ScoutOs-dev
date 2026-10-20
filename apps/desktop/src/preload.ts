import { ipcRenderer } from "electron";

// Speaks the same window.postMessage protocol as the Chrome extension's content script, so the web app's
// automatic pairing works unchanged. Adds "client: desktop" and LinkedIn login status, plus a way for the
// page to open the in-app LinkedIn login window.
const post = (data: object) => window.postMessage(data, location.origin);

async function announce() {
  const s = (await ipcRenderer.invoke("agent:state")) as { paired: boolean; deviceId: string | null; linkedInSession: boolean } | null;
  if (!s) return;
  post({ type: "mesh-ext:ready", client: "desktop", paired: s.paired, deviceId: s.deviceId, linkedInSession: s.linkedInSession });
}

window.addEventListener("DOMContentLoaded", () => void announce());
ipcRenderer.on("agent:changed", () => void announce());

window.addEventListener("message", (e: MessageEvent) => {
  if (e.source !== window || e.origin !== location.origin) return;
  const d = e.data as { type?: string; token?: unknown; deviceId?: unknown; expiresAt?: unknown };
  if (d?.type === "mesh-ext:ping") return void announce();
  if (d?.type === "mesh-ext:linkedin-login") return void ipcRenderer.invoke("agent:linkedin-login");
  if (d?.type === "mesh-ext:run") return void ipcRenderer.invoke("agent:run");
  if (d?.type !== "mesh-ext:pair" || typeof d.token !== "string") return;
  void ipcRenderer
    .invoke("agent:pair", { token: d.token, deviceId: d.deviceId, expiresAt: d.expiresAt })
    .then((r: { ok: boolean; error?: string }) =>
      post(r.ok ? { type: "mesh-ext:paired", deviceId: d.deviceId ?? null } : { type: "mesh-ext:pair-failed", error: r.error ?? "pairing failed" }),
    );
});
