"use client";

import { useActionState, useState, useTransition } from "react";
import {
  addToAccessList,
  deleteUserAction,
  removeFromAccessList,
  setSignupMode,
  signOutUser,
  suspendUser,
  unsuspendUser,
  type AdminResult,
} from "@/app/admin/actions";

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
