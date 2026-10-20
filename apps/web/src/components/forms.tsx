"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { FormState } from "@/app/actions";

type Action = (state: FormState, form: FormData) => Promise<FormState>;

export function LoginForm({ action }: { action: Action }) {
  const [state, run, pending] = useActionState(action, undefined);
  return (
    <form action={run} style={{ display: "grid", gap: 10 }}>
      <label className="cap" htmlFor="email">Email</label>
      <input className="field" id="email" name="email" type="email" required placeholder="you@example.com" autoFocus />
      <button className="btn" disabled={pending} style={{ justifyContent: "center" }}>{pending ? "Signing in…" : "Continue"}</button>
      {state?.error && <div className="err">{state.error}</div>}
    </form>
  );
}

export function AddContactForm({ action }: { action: Action }) {
  const [state, run, pending] = useActionState(action, undefined);
  return (
    <form action={run} style={{ flex: 1 }}>
      <div style={{ display: "flex", gap: 8 }}>
        <input className="field" name="url" type="text" required autoFocus placeholder="Paste a LinkedIn profile URL" aria-label="LinkedIn profile URL" />
        <button className="btn" disabled={pending}>{pending ? "Adding…" : "Add"}</button>
      </div>
      {state?.error && <div className="err">{state.error}</div>}
    </form>
  );
}

export function OverrideForm({ action, current, hasOverride }: { action: Action; current: string; hasOverride: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState(async (s: FormState, f: FormData) => {
    const r = await action(s, f);
    if (!r?.error) setOpen(false);
    return r;
  }, undefined);
  if (!open) {
    return <button type="button" className="tlink" onClick={() => setOpen(true)}>Edit</button>;
  }
  return (
    <form action={run} style={{ display: "grid", gap: 6, marginTop: 6 }}>
      <input className="field" name="value" type="text" defaultValue={current} autoFocus />
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button className="btn" disabled={pending}>Save</button>
        {hasOverride && <button className="btn ghost" name="clear" value="1" disabled={pending}>Use LinkedIn value</button>}
        <button type="button" className="tlink" onClick={() => setOpen(false)}>Cancel</button>
      </div>
      {state?.error && <div className="err">{state.error}</div>}
    </form>
  );
}

// Re-renders the server page while a refresh job is in flight.
export function AutoRefresh({ active, everyMs = 2500 }: { active: boolean; everyMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => router.refresh(), everyMs);
    return () => clearInterval(t);
  }, [active, everyMs, router]);
  return null;
}

type Creds = { token: string; deviceId: string; expiresAt: string };
type ExtMessage =
  | { type: "mesh-ext:ready"; paired: boolean; deviceId: string | null; client?: "desktop"; linkedInSession?: boolean }
  | { type: "mesh-ext:paired"; deviceId: string }
  | { type: "mesh-ext:pair-failed"; error: string };

// Talks to the extension's content script on this page (window.postMessage, same origin only).
function useExtension(onMessage?: (m: ExtMessage) => void) {
  const [ext, setExt] = useState<{
    detected: boolean | null;
    paired: boolean;
    deviceId: string | null;
    desktop: boolean;
    linkedInSession: boolean | null;
  }>({ detected: null, paired: false, deviceId: null, desktop: false, linkedInSession: null });
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.source !== window || e.origin !== window.location.origin || typeof e.data?.type !== "string") return;
      const m = e.data as ExtMessage;
      if (m.type === "mesh-ext:ready") {
        setExt({ detected: true, paired: m.paired, deviceId: m.deviceId, desktop: m.client === "desktop", linkedInSession: m.linkedInSession ?? null });
      }
      if (m.type === "mesh-ext:paired") setExt((x) => ({ ...x, detected: true, paired: true, deviceId: m.deviceId }));
      onMessage?.(m);
    };
    window.addEventListener("message", onMsg);
    window.postMessage({ type: "mesh-ext:ping" }, window.location.origin);
    const t = setTimeout(() => setExt((x) => (x.detected === null ? { ...x, detected: false } : x)), 1500);
    return () => {
      window.removeEventListener("message", onMsg);
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const send = (c: Creds) => window.postMessage({ type: "mesh-ext:pair", ...c }, window.location.origin);
  const command = (type: "mesh-ext:linkedin-login" | "mesh-ext:run") => window.postMessage({ type }, window.location.origin);
  return { ext, send, command };
}

// Mounted on every signed-in page: if the extension is installed but not paired to this account (or its
// token is close to expiring), it gets a fresh token without anyone clicking anything.
export function ExtensionAutoPair({ ensure }: { ensure: (deviceId: string | null, client: "desktop" | "extension") => Promise<Creds | null> }) {
  const [busy, setBusy] = useState(false);
  const { ext, send } = useExtension();
  useEffect(() => {
    if (!ext.detected || busy) return;
    setBusy(true);
    ensure(ext.paired ? ext.deviceId : null, ext.desktop ? "desktop" : "extension")
      .then((creds) => creds && send(creds))
      .catch(() => {})
      .finally(() => setBusy(false));
    // Run once per detection, not on every state change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ext.detected]);
  return null;
}

// LinkedIn settings page: shows what the automatic pairing did, with a manual fallback.
export function PairButton({ pair }: { pair: (client: "desktop" | "extension") => Promise<Creds> }) {
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const { ext, send, command } = useExtension((m) => {
    if (m.type === "mesh-ext:pair-failed") setError(m.error);
    if (m.type === "mesh-ext:paired") setError(null);
  });

  async function connect(manual: boolean) {
    setPending(true);
    setError(null);
    try {
      const creds = await pair(ext.desktop ? "desktop" : "extension");
      if (manual) setToken(creds.token);
      else send(creds);
    } finally {
      setPending(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: 10 }}>
      {ext.detected === null && <div className="small muted">Looking for the extension…</div>}
      {ext.detected && ext.paired && !error && (
        <div className="okc">
          {ext.desktop ? "Mac app connected." : "Extension connected."} It pairs and renews its access automatically.
        </div>
      )}
      {ext.detected && !ext.paired && !error && <div className="small muted">Connecting the {ext.desktop ? "Mac app" : "extension"}…</div>}
      {ext.desktop && ext.linkedInSession === false && (
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <span className="warnc">Not signed in to LinkedIn in the app.</span>
          <button className="btn" onClick={() => command("mesh-ext:linkedin-login")}>Sign in to LinkedIn</button>
        </div>
      )}
      {ext.desktop && ext.linkedInSession && (
        <div className="small muted">
          Signed in to LinkedIn inside the app. <button className="tlink blue" onClick={() => command("mesh-ext:run")}>Sync now</button>
        </div>
      )}
      {ext.detected === false && (
        <div className="small warnc">
          Neither the Mac app nor the Chrome extension is running for this page. 
          Open this app in the Mesh clone Mac app, or load the extension at chrome://extensions (Load unpacked →
          apps/extension/dist) and reload this page.
        </div>
      )}
      {error && <div className="err">The extension couldn&apos;t pair: {error}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {ext.detected && (
          <button className="tlink" onClick={() => connect(false)} disabled={pending}>{pending ? "Reconnecting…" : "Reconnect"}</button>
        )}
        {!ext.desktop && <button className="tlink" onClick={() => connect(true)} disabled={pending}>Pair manually with a token</button>}
      </div>
      {token && (
        <div className="small">
          <div className="muted">Paste this into the extension popup under “Pair with a token”. It is shown only once.</div>
          <code style={{ display: "block", wordBreak: "break-all", padding: 8, marginTop: 6, background: "var(--chip)", borderRadius: 6 }}>{token}</code>
        </div>
      )}
    </div>
  );
}

// Shown at the top of every page inside the Mac app while it isn't signed in to LinkedIn.
export function LinkedInSignInBanner() {
  const { ext, command } = useExtension();
  if (!ext.desktop || ext.linkedInSession !== false) return null;
  return (
    <div className="notice" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
      <span>
        <b>Not signed in to LinkedIn.</b> Sign in with your own account to sync your connections.
      </span>
      <button className="btn" onClick={() => command("mesh-ext:linkedin-login")}>
        Sign in to LinkedIn
      </button>
    </div>
  );
}
