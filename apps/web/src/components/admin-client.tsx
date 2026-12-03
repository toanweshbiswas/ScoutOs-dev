"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import { type LiveRow } from "@/lib/admin";
import {
  addToAccessList,
  deleteUserAction,
  removeFromAccessList,
  pauseUser,
  retryUser,
  setSignupMode,
  setUserCap,
  setVmSync,
  signOutUser,
  suspendUser,
  unsuspendUser,
  type AdminResult,
} from "@/app/admin/actions";

// Live "who's syncing now, and where" — polls /api/admin/live every few seconds. The Mac app (home IP) is the
// left column; the VM runner (datacenter IP) is the right. A user can briefly show in both during a handoff.
export function LiveSync({ initial }: { initial: LiveRow[] }) {
  const [rows, setRows] = useState<LiveRow[]>(initial);
  useEffect(() => {
    let gone = false;
    const tick = async () => {
      try {
        const r = await fetch("/api/admin/live", { cache: "no-store" });
        if (!r.ok) return;
        const j = (await r.json()) as { rows: LiveRow[] };
        if (!gone) setRows(j.rows);
      } catch {}
    };
    const id = setInterval(tick, 3000);
    return () => {
      gone = true;
      clearInterval(id);
    };
  }, []);
  const ago = (s: number | null) => (s == null ? "" : s < 60 ? `${s}s ago` : `${Math.floor(s / 60)}m ago`);
  const col = (title: string, list: LiveRow[], pick: (r: LiveRow) => number | null) => (
    <div style={{ flex: "1 1 240px", minWidth: 0 }}>
      <div className="cap">{title} · {list.length}</div>
      {list.length ? (
        list.map((r) => (
          <div key={r.userId} className="small" style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "2px 0" }}>
            <span className="adm-email" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.email ?? "(no email)"}</span>
            <span className="muted" style={{ flex: "none" }}>{ago(pick(r))}</span>
          </div>
        ))
      ) : (
        <div className="small muted">No one right now</div>
      )}
    </div>
  );
  return (
    <section className="set-card" style={{ margin: "0 0 16px" }}>
      <div className="set-line" style={{ padding: "0 0 8px" }}>
        <b>Syncing now</b>
        <span className="small muted" style={{ flex: "none" }}>live · refreshes every 3s (devices check in every ~30–60s)</span>
      </div>
      <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
        {col("On the app (Mac)", rows.filter((r) => r.app), (r) => r.appSeconds)}
        {col("On the VM", rows.filter((r) => r.vm), (r) => r.vmSeconds)}
      </div>
    </section>
  );
}

// Global VM failover kill switch (runtime, no redeploy).
export function VmSwitch({ on }: { on: boolean }) {
  const [cur, setCur] = useState(on);
  const [pending, start] = useTransition();
  const toggle = () =>
    start(async () => {
      const r = await setVmSync(!cur);
      if (r?.ok) setCur(!cur);
    });
  return (
    <button className={`btn sm${cur ? "" : " ghost"}`} disabled={pending} onClick={toggle} aria-pressed={cur}>
      {pending ? "…" : cur ? "VM sync: ON" : "VM sync: OFF"}
    </button>
  );
}

// Per-user sync controls for the Sync & Safety tab: pause/resume, and lift a rate-limit pause now.
export function SyncRowControls({ id, paused }: { id: string; paused: boolean }) {
  const [isPaused, setIsPaused] = useState(paused);
  const [pending, start] = useTransition();
  const act = (fn: () => Promise<AdminResult>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      if (r?.ok) after?.();
    });
  return (
    <span className="adm-btns" style={{ gap: 4 }}>
      {isPaused ? (
        <button className="btn ghost sm" disabled={pending} onClick={() => act(() => pauseUser(id, false), () => setIsPaused(false))}>Resume</button>
      ) : (
        <button className="btn ghost sm" disabled={pending} onClick={() => act(() => pauseUser(id, true), () => setIsPaused(true))}>Pause</button>
      )}
      <button className="btn ghost sm" disabled={pending} onClick={() => act(() => retryUser(id))} title="Lift a LinkedIn rate-limit pause now">Retry now</button>
    </span>
  );
}

// Per-user daily full-profile cap (shared by the Mac app and the VM). Admin can change it inline.
export function UserCap({ id, cap }: { id: string; cap: number }) {
  const [cur, setCur] = useState(cap);
  const [pending, start] = useTransition();
  const set = (n: number) =>
    start(async () => {
      const r = await setUserCap(id, n);
      if (r?.ok) setCur(n);
    });
  return (
    <span className="adm-btns" style={{ gap: 4 }}>
      {[150, 300, 500].map((n) => (
        <button key={n} className={`tlink${n === cur ? " blue" : ""}`} disabled={pending} aria-pressed={n === cur} onClick={() => set(n)}>
          {n}
        </button>
      ))}
    </span>
  );
}

// One row's actions. Destructive ones open a small confirmation panel instead of a browser confirm().
export function UserActions({ id, email, suspended, admin }: { id: string; email: string; suspended: boolean; admin: boolean }) {
  const [open, setOpen] = useState<null | "suspend" | "delete">(null);
  const [reason, setReason] = useState("");
  const [typed, setTyped] = useState("");
  const [msg, setMsg] = useState<AdminResult>();
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<AdminResult>) =>
    start(async () => {
      const r = await fn();
      setMsg(r);
      if (r?.ok) setOpen(null);
    });

  return (
    <div className="adm-actions">
      <div className="adm-btns">
        <button className="btn ghost sm" disabled={pending} onClick={() => run(() => signOutUser(id))} title="End all their sessions and unpair their sync">
          Sign out
        </button>
        {suspended ? (
          <button className="btn ghost sm" disabled={pending} onClick={() => run(() => unsuspendUser(id))}>
            Unsuspend
          </button>
        ) : (
          <button className="btn ghost sm" disabled={pending || admin} title={admin ? "Admins can't be suspended" : ""} onClick={() => setOpen(open === "suspend" ? null : "suspend")}>
            Suspend
          </button>
        )}
        <button className="btn ghost sm danger" disabled={pending || admin} title={admin ? "Admins can't be deleted" : ""} onClick={() => setOpen(open === "delete" ? null : "delete")}>
          Delete
        </button>
      </div>
      {open === "suspend" && (
        <div className="adm-confirm">
          <span className="small muted">They&apos;re signed out everywhere and can&apos;t sign in until you unsuspend them. Their data stays.</span>
          <input className="field" placeholder="Reason (optional, only admins see it)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <div className="adm-btns">
            <button className="btn sm" disabled={pending} onClick={() => run(() => suspendUser(id, reason))}>
              {pending ? "Suspending…" : "Suspend"}
            </button>
            <button className="btn ghost sm" onClick={() => setOpen(null)}>Cancel</button>
          </div>
        </div>
      )}
      {open === "delete" && (
        <div className="adm-confirm">
          <span className="small">
            Deletes the account and <b>all</b> its data: contacts, notes, LinkedIn sync, photos. This can&apos;t be undone. Type{" "}
            <code>{email}</code> to confirm.
          </span>
          <input className="field" placeholder={email} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          <div className="adm-btns">
            <button className="btn sm danger-solid" disabled={pending || typed.trim().toLowerCase() !== email.toLowerCase()} onClick={() => run(() => deleteUserAction(id, typed))}>
              {pending ? "Deleting…" : "Delete forever"}
            </button>
            <button className="btn ghost sm" onClick={() => setOpen(null)}>Cancel</button>
          </div>
        </div>
      )}
      {msg?.error && <div className="err">{msg.error}</div>}
      {msg?.ok && <div className="small okc">{msg.ok}</div>}
    </div>
  );
}

export function AddAccessForm() {
  const [state, action, pending] = useActionState(addToAccessList, undefined);
  return (
    <form action={action} className="adm-add" key={state?.error ? `e${state.error}${state.emails}` : "ok"}>
      <textarea className="field" name="emails" rows={2} placeholder="name@gmail.com, another@company.com" required defaultValue={state?.emails} />
      <input className="field" name="note" placeholder="Note (optional), e.g. who they are" defaultValue={state?.note} />
      <div className="adm-btns">
        <button className="btn" disabled={pending}>{pending ? "Adding…" : "Allow to sign up"}</button>
        {state?.error && <span className="err" style={{ margin: 0 }}>{state.error}</span>}
        {state?.ok && <span className="small okc">{state.ok}</span>}
      </div>
    </form>
  );
}

export function RemoveAccessButton({ email }: { email: string }) {
  const [pending, start] = useTransition();
  return (
    <button className="tlink" disabled={pending} onClick={() => start(() => removeFromAccessList(email))}>
      {pending ? "Removing…" : "Remove"}
    </button>
  );
}

export function SignupModeSwitch({ mode }: { mode: "open" | "invite" }) {
  const [pending, start] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const next = mode === "open" ? "invite" : "open";
  return (
    <div className="adm-actions" style={{ alignItems: "flex-end" }}>
      {!confirming ? (
        <button className="btn ghost sm" disabled={pending} onClick={() => setConfirming(true)}>
          {next === "invite" ? "Make invite-only" : "Open sign-up to anyone"}
        </button>
      ) : (
        <div className="adm-btns">
          <span className="small muted">
            {next === "invite" ? "Everyone with an account keeps access." : "Anyone with a Google account can sign up."}
          </span>
          <button className="btn sm" disabled={pending} onClick={() => start(async () => (await setSignupMode(next), setConfirming(false)))}>
            {pending ? "Saving…" : "Confirm"}
          </button>
          <button className="btn ghost sm" onClick={() => setConfirming(false)}>Cancel</button>
        </div>
      )}
    </div>
  );
}
