import Link from "next/link";
import type { Metadata } from "next";
import { AddAccessForm, LiveSync, RemoveAccessButton, SignupModeSwitch, SyncRowControls, UserActions, UserCap, VmSwitch } from "@/components/admin-client";
import { agoText } from "@/components/ui";
import { SOCIALS, attentionCount, connectedSocials, liveActivity, loadAccessList, loadAudit, loadOverview, loadSync, loadSystem, loadUsers, requireAdmin, signupMode, type AuditRow } from "@/lib/admin";

export const metadata: Metadata = { title: "SapienOs Admin" };

const TABS = [
  ["users", "Users"],
  ["sync", "Sync & Safety"],
  ["system", "System"],
  ["access", "Access"],
  ["activity", "Activity"],
] as const;
type Tab = (typeof TABS)[number][0];

export default async function Admin({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string }> }) {
  const me = await requireAdmin();
  const sp = await searchParams;
  const tab: Tab = TABS.some(([k]) => k === sp.tab) ? (sp.tab as Tab) : "users";
  const q = (sp.q ?? "").slice(0, 100);
  const [ov, mode, attention, live] = await Promise.all([loadOverview(), signupMode(), attentionCount(), liveActivity()]);

  return (
    <div className="adm">
      <header className="adm-head">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className="logo" aria-hidden="true">S</span>
          <div>
            <h1>SapienOs Admin</h1>
            <span className="small muted">Signed in as {me.email}</span>
          </div>
        </div>
        <Link className="btn ghost sm" href="/">Back to the app</Link>
      </header>

      <section className="adm-stats" aria-label="Overview">
        <Stat label="Users" value={ov.users} />
        <Stat label="New this week" value={ov.newThisWeek} />
        <Stat label="Active this week" value={ov.activeThisWeek} />
        <Stat label="Socials connected" value={ov.linkedIn} sub={`of ${ov.users.toLocaleString()} ${ov.users === 1 ? "user" : "users"} · LinkedIn`} />
        <Stat label="Contacts" value={ov.contacts} />
        <Stat label="Profiles synced" value={ov.profilesSynced} sub={`of ${ov.contacts.toLocaleString()} contacts`} />
        <Stat label="Photo storage" value={ov.storageMb === null ? "—" : `${ov.storageMb.toFixed(0)} MB`} sub={ov.storageMb === null ? undefined : "of 1 GB free"} />
        <Stat label="Sign-up" value={mode === "open" ? "Open" : "Invite-only"} />
        <Stat label="Needs attention" value={attention} sub={attention ? "sync problems, listed first under Users" : "every sync looks healthy"} />
        {ov.suspended > 0 && <Stat label="Suspended" value={ov.suspended} />}
      </section>

      <LiveSync initial={live} />

      <nav className="adm-tabs" aria-label="Admin sections">
        {TABS.map(([k, l]) => (
          <Link key={k} href={`/admin?tab=${k}`} aria-current={tab === k ? "page" : undefined}>
            {l}
          </Link>
        ))}
      </nav>

      {tab === "users" && <Users q={q} />}
      {tab === "sync" && <Sync />}
      {tab === "system" && <System />}
      {tab === "access" && <Access mode={mode} />}
      {tab === "activity" && <Activity />}
    </div>
  );
}

// "2,100 of 3,365 · 62%" with a thin progress bar.
function OfTotal({ n, of }: { n: number; of: number }) {
  const pct = of ? Math.min(100, Math.round((n / of) * 100)) : 0;
  return (
    <span className="adm-of">
      <span>
        {n.toLocaleString()} <span className="muted">of {of.toLocaleString()} · {pct}%</span>
      </span>
      <span className="adm-bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></span>
    </span>
  );
}

function Stat({ label, value, sub }: { label: string; value: number | string; sub?: string }) {
  return (
    <div className="adm-stat">
      <span className="cap">{label}</span>
      <b>{typeof value === "number" ? value.toLocaleString() : value}</b>
      {sub && <span className="small muted">{sub}</span>}
    </div>
  );
}

async function Users({ q }: { q: string }) {
  const users = await loadUsers(q);
  return (
    <section>
      <form className="adm-search" action="/admin">
        <input type="hidden" name="tab" value="users" />
        <input className="field" name="q" defaultValue={q} placeholder="Search by email or name" aria-label="Search users" />
        <button className="btn ghost">Search</button>
        {q && <Link className="tlink" href="/admin?tab=users">Clear</Link>}
      </form>
      <p className="small muted" style={{ margin: "0 0 10px" }}>
        {users.length.toLocaleString()} {users.length === 1 ? "user" : "users"}
        {q ? ` matching “${q}”` : ""}. To add someone, allow their email under Access (or keep sign-up open); they join by signing in with Google.
      </p>
      <div className="adm-list">
        {users.map((u) => {
          const socials = connectedSocials(u);
          const li = !u.linkedInHandle ? (u.devices ? "Waiting for LinkedIn sign-in" : "Not connected") : u.linkedInStatus === "needs_auth" ? "Signed out of LinkedIn" : "Connected";
          return (
            <article key={u.id} className={`adm-user${u.suspendedAt ? " off" : ""}`}>
              <div className="adm-who">
                <span className="me">{(u.name ?? u.email ?? "?").trim()[0]?.toUpperCase()}</span>
                <div style={{ minWidth: 0 }}>
                  <div className="adm-email">
                    {u.email ?? "(no email)"}
                    {u.admin && <span className="adm-tag">Admin</span>}
                    {u.suspendedAt && <span className="adm-tag bad">Suspended</span>}
                    {u.mode !== "idle" && <span className="adm-tag">{u.mode === "vm" ? "On VM" : "On app"}</span>}
                  </div>
                  <div className="small muted">
                    {u.name ? `${u.name} · ` : ""}joined {agoText(u.createdAt)} · last active {agoText(u.lastSeenAt ?? u.lastSignInAt)}
                  </div>
                  {u.suspendedAt && (
                    <div className="small warnc">
                      Suspended {agoText(u.suspendedAt)}
                      {u.suspendedReason ? `: ${u.suspendedReason}` : ""}
                    </div>
                  )}
                  {u.issues.map((i) => (
                    <div key={i.text} className={`adm-issue ${i.level}`}>
                      {i.text}
                    </div>
                  ))}
                  {u.photosWaiting > 0 && <div className="small muted">{u.photosWaiting.toLocaleString()} photos still being saved</div>}
                </div>
              </div>
              <dl className="adm-facts">
                <div>
                  <dt className="cap">Socials</dt>
                  <dd>
                    {socials.length} of {SOCIALS.length}
                    <span className="muted">{socials.length ? ` · ${socials.join(", ")}` : ""}</span>
                  </dd>
                </div>
                <div>
                  <dt className="cap">LinkedIn</dt>
                  <dd title={u.linkedInHandle ? `@${u.linkedInHandle}` : ""}>{u.linkedInName ? `${u.linkedInName} · ${li}` : li}</dd>
                </div>
                <div>
                  <dt className="cap">Connections imported</dt>
                  <dd>
                    {u.connectionsTotal === null && !u.connectionsImported ? (
                      <span className="muted">Not started</span>
                    ) : (
                      <OfTotal n={u.connectionsImported} of={u.connectionsTotal ?? u.connectionsImported} />
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="cap">Profiles synced</dt>
                  <dd>{u.profilesTotal ? <OfTotal n={u.profilesSynced} of={u.profilesTotal} /> : <span className="muted">None yet</span>}</dd>
                </div>
                <div><dt className="cap">Profiles found</dt><dd>{u.contacts.toLocaleString()}</dd></div>
                <div><dt className="cap">Synced today</dt><dd>{u.profilesToday.toLocaleString()}</dd></div>
                <div><dt className="cap">Daily cap</dt><dd><UserCap id={u.id} cap={u.dailyCap} /></dd></div>
                <div><dt className="cap">Sync devices</dt><dd>{u.devices}</dd></div>
                <div><dt className="cap">Sessions</dt><dd>{u.sessions}</dd></div>
              </dl>
              <UserActions id={u.id} email={u.email ?? ""} suspended={Boolean(u.suspendedAt)} admin={u.admin} />
            </article>
          );
        })}
        {!users.length && <p className="muted">No users{q ? " match that search" : " yet"}.</p>}
      </div>
    </section>
  );
}

async function Access({ mode }: { mode: "open" | "invite" }) {
  const list = await loadAccessList();
  return (
    <section style={{ display: "grid", gap: 18 }}>
      <div className="set-card">
        <div className="set-line" style={{ flexWrap: "wrap", padding: "10px 0" }}>
          <span style={{ minWidth: 0, flex: "1 1 260px" }}>
            <b>Sign-up is {mode === "open" ? "open" : "invite-only"}</b>
            <span className="small muted" style={{ display: "block" }}>
              {mode === "open"
                ? "Anyone with a verified Google account can create an account."
                : "Only the emails below (and admins) can create an account. Existing accounts keep working."}
            </span>
          </span>
          <SignupModeSwitch mode={mode} />
        </div>
      </div>

      <div>
        <h2 className="adm-h2">Allow emails to sign up</h2>
        <p className="small muted" style={{ marginTop: 0 }}>
          Paste one or more emails. They sign up by opening the app and choosing Continue with Google with that email.
          {mode === "open" ? " Sign-up is open right now, so this list only matters once you make it invite-only." : ""}
          {" "}Also add them as Test users in Google Cloud if your Google sign-in is still in testing.
        </p>
        <AddAccessForm />
      </div>

      <div>
        <h2 className="adm-h2">Access list ({list.length})</h2>
        <div className="set-card">
          {list.map((a) => (
            <div key={a.email} className="set-line">
              <span style={{ minWidth: 0 }}>
                <span className="adm-email">{a.email}</span>
                <span className="small muted" style={{ display: "block" }}>
                  {a.joined ? "Has an account" : "Hasn't signed up yet"} · added {agoText(a.createdAt)}
                  {a.note ? ` · ${a.note}` : ""}
                </span>
              </span>
              <RemoveAccessButton email={a.email} />
            </div>
          ))}
          {!list.length && <p className="small muted">No emails yet.</p>}
        </div>
      </div>
    </section>
  );
}

const ACTIONS: Record<string, string> = {
  "access.add": "allowed to sign up",
  "access.remove": "removed from the access list",
  "signup.invite_only": "made sign-up invite-only",
  "signup.open": "opened sign-up to anyone",
  "user.suspend": "suspended",
  "user.unsuspend": "unsuspended",
  "user.sign_out": "signed out everywhere",
  "user.set_cap": "changed the daily cap for",
  "user.delete": "deleted",
};

async function Activity() {
  const rows = await loadAudit(100);
  return (
    <section className="set-card">
      {rows.map((r: AuditRow) => (
        <div key={r.id} className="set-line">
          <span style={{ minWidth: 0 }}>
            <b>{r.adminEmail ?? "an admin"}</b> {ACTIONS[r.action] ?? r.action}
            {r.targetEmail ? <> <b>{r.targetEmail}</b></> : null}
            {typeof r.detail?.reason === "string" && <span className="muted">: {r.detail.reason}</span>}
          </span>
          <span className="small muted" style={{ flex: "none" }} title={new Date(r.at).toLocaleString()}>
            {agoText(r.at)}
          </span>
        </div>
      ))}
      {!rows.length && <p className="small muted">Nothing yet. Every change made here shows up in this log.</p>}
    </section>
  );
}

async function Sync() {
  const [sys, rows] = await Promise.all([loadSystem(), loadSync()]);
  return (
    <section style={{ display: "grid", gap: 14 }}>
      <div className="set-card">
        <div className="set-line" style={{ flexWrap: "wrap" }}>
          <span style={{ minWidth: 0, flex: "1 1 260px" }}>
            <b>VM failover</b>
            <span className="small muted" style={{ display: "block" }}>
              When a user&apos;s Mac is offline, the VM syncs from the datacenter IP — slower pace, and it stands down on any LinkedIn flag.
              {sys.vmSyncSource === "env" ? " (currently set by the server env; toggling here takes over.)" : ""}
            </span>
          </span>
          <VmSwitch on={sys.vmSyncOn} />
        </div>
        <div className="small muted" style={{ paddingTop: 8 }}>
          VM pace ~{sys.vmMaxSpacingS}s/profile · cap {sys.defaultCap}/day (max {sys.maxCap}) · {sys.cookiesStored} cookie{sys.cookiesStored === 1 ? "" : "s"} stored for failover
        </div>
      </div>
      <div className="adm-list">
        {rows.map((r) => {
          const paused = r.userPaused || Boolean(r.pausedUntil && r.pausedUntil.getTime() > Date.now());
          const stoodDown = Boolean(r.vmStoodDownUntil && r.vmStoodDownUntil.getTime() > Date.now());
          return (
            <article key={r.userId} className={`adm-user${paused ? " off" : ""}`}>
              <div className="adm-who">
                <div style={{ minWidth: 0 }}>
                  <div className="adm-email">
                    {r.email ?? "(no email)"}
                    {r.mode !== "idle" && <span className="adm-tag">{r.mode === "vm" ? "On VM" : "On app"}</span>}
                    {r.status === "needs_auth" && <span className="adm-tag bad">Signed out</span>}
                    {paused && <span className="adm-tag bad">Paused</span>}
                    {stoodDown && <span className="adm-tag">VM standing down</span>}
                  </div>
                  <div className="small muted">
                    {r.profilesToday}/{r.dailyCap} today
                    {r.rateLimits ? ` · ${r.rateLimits} rate-limit${r.rateLimits === 1 ? "" : "s"} in a row` : ""}
                    {` · cookie ${r.cookieAt ? agoText(r.cookieAt) : "none"}`}
                    {` · last fetch ${r.lastLeaseAt ? agoText(r.lastLeaseAt) : "never"}`}
                  </div>
                </div>
              </div>
              <SyncRowControls id={r.userId} paused={paused} />
            </article>
          );
        })}
        {!rows.length && <p className="muted">No connected accounts yet.</p>}
      </div>
    </section>
  );
}

async function System() {
  const s = await loadSystem();
  const vmLive = Boolean(s.vmLastSeenAt && Date.now() - new Date(s.vmLastSeenAt).getTime() < 300_000);
  const Row = ({ label, ok, detail }: { label: string; ok: boolean; detail: string }) => (
    <div className="set-line">
      <span>
        <span style={{ color: ok ? "#38d39f" : "#ff6b6b", marginRight: 8 }}>●</span>
        <b>{label}</b>
      </span>
      <span className="small muted" style={{ flex: "none" }}>{detail}</span>
    </div>
  );
  return (
    <section className="set-card">
      <Row label="Database" ok={s.dbOk} detail="Oracle Postgres · reachable" />
      <Row label="Offline copy (PowerSync)" ok={s.powerSync} detail={s.powerSync ? "Configured" : "Not configured"} />
      <Row label="Cookie encryption" ok={s.cookieCrypto} detail={s.cookieCrypto ? `On · ${s.cookiesStored} stored` : "Off"} />
      <Row label="VM runner" ok={vmLive} detail={s.vmLastSeenAt ? `last active ${agoText(s.vmLastSeenAt)} · ${s.vmDevices} device${s.vmDevices === 1 ? "" : "s"}` : "no activity yet"} />
      <Row label="VM sync" ok={s.vmSyncOn} detail={`${s.vmSyncOn ? "On" : "Off"} (${s.vmSyncSource}) · ~${s.vmMaxSpacingS}s/profile · cap ${s.defaultCap}/${s.maxCap}`} />
      <Row label="App check-ins" ok={Boolean(s.appLastSeenAt)} detail={s.appLastSeenAt ? `last ${agoText(s.appLastSeenAt)}` : "none yet"} />
    </section>
  );
}
