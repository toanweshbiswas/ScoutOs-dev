declare const __APP_ORIGIN__: string;

type State = {
  paired: boolean;
  apiBase: string | null;
  linkedInSession: boolean;
  lastTick?: { state: string; processed?: number; reason?: string; detail?: string; nextInMs?: number; at: number; signedInAs?: string; expected?: string };
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const send = <T,>(msg: unknown) => chrome.runtime.sendMessage(msg) as Promise<T>;

function describe(s: State): string {
  const t = s.lastTick;
  if (!t) return "Not run yet.";
  const when = new Date(t.at).toLocaleTimeString();
  switch (t.state) {
    case "needs_auth": return `${when}: logged out of LinkedIn. Log in at linkedin.com.`;
    case "error": return `${when}: error: ${t.detail}`;
    case "unpaired": return `${when}: not paired.`;
    case "wrong_account": return `${when}: Chrome is signed in to LinkedIn as ${t.signedInAs}, but your workspace syncs ${t.expected}. Nothing is fetched.`;
    default: return `${when}: refreshed ${t.processed ?? 0}, then ${t.reason ?? "idle"}.`;
  }
}

async function render() {
  const s = await send<State>({ type: "state" });
  $("paired").hidden = !s.paired;
  $("unpaired").hidden = s.paired;
  $("pairForm").hidden = s.paired; // pairing is automatic; the token form is only a fallback
  $("app").textContent = s.apiBase ?? "";
  $("app").setAttribute("href", s.apiBase ? `${s.apiBase}/linkedin` : "#");
  $("session").textContent = s.linkedInSession ? "Logged in to LinkedIn" : "Not logged in to LinkedIn";
  $("session").className = s.linkedInSession ? "ok" : "bad";
  $("last").textContent = describe(s);
}

$<HTMLInputElement>("apiBase").value = __APP_ORIGIN__;
$("pairForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const r = await send<{ ok: boolean; error?: string }>({
    type: "pair",
    token: $<HTMLInputElement>("token").value.trim(),
    apiBase: $<HTMLInputElement>("apiBase").value.trim(),
  });
  $("err").textContent = r.ok ? "" : r.error ?? "Could not pair";
  render();
});
$("run").addEventListener("click", async () => {
  $("run").setAttribute("disabled", "");
  await send({ type: "wake" });
  $("run").removeAttribute("disabled");
  render();
});
$("unpair").addEventListener("click", async () => {
  await send({ type: "unpair" });
  render();
});
render();
