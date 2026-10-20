// Runs only on the app's own origin (see build.mjs). Bridges the app's pages to the service worker so
// pairing and re-pairing happen without anyone copying tokens. Tokens go nowhere except this extension.
const post = (data: object) => window.postMessage(data, location.origin);

// Tell the page we're here and whether we're paired (and as which device), so it can pair us if needed.
function announce() {
  chrome.runtime.sendMessage({ type: "state" }, (s: { paired?: boolean; deviceId?: string | null } | undefined) => {
    if (chrome.runtime.lastError) return;
    post({ type: "mesh-ext:ready", paired: Boolean(s?.paired), deviceId: s?.deviceId ?? null });
  });
}
announce();

window.addEventListener("message", (e: MessageEvent) => {
  if (e.source !== window || e.origin !== location.origin) return;
  const d = e.data as { type?: string; token?: unknown; deviceId?: unknown; expiresAt?: unknown };
  if (d?.type === "mesh-ext:ping") return announce();
  if (d?.type !== "mesh-ext:pair" || typeof d.token !== "string") return;
  chrome.runtime.sendMessage(
    { type: "pair", token: d.token, deviceId: d.deviceId, expiresAt: d.expiresAt, apiBase: location.origin },
    (r: { ok?: boolean; error?: string } | undefined) => {
      if (r?.ok) post({ type: "mesh-ext:paired", deviceId: d.deviceId ?? null });
      else post({ type: "mesh-ext:pair-failed", error: r?.error ?? chrome.runtime.lastError?.message ?? "no answer from the extension" });
    },
  );
});
