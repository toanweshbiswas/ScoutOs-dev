import Link from "next/link";
import { logout, logoutEverywhere } from "../actions";
import { CloseSettings, PrefToggle, ReminderTime, ThemeChoice } from "@/components/crm-client";
import { SHORTCUTS } from "@/lib/shortcuts";
import { SwitchAccountButton } from "@/components/client";
import { Shell } from "@/components/shell";
import { ACCOUNT_STATE, AppMark, Icon, agoText } from "@/components/ui";
import { currentUser } from "@/lib/auth";
import { loadPrefs } from "@/lib/crm";
import { db, one } from "@/lib/db";
import { env } from "@/lib/env";
import { loadRunPanel } from "@/lib/feed";

const SECTIONS = [
  ["general", "General", Icon.settings(16)],
  ["integrations", "Integrations", Icon.linkOut(16)],
  ["appearance", "Appearance", Icon.theme(16)],
  ["shortcuts", "Keyboard shortcuts", Icon.command(16)],
  ["about", "About", Icon.spark(16)],
] as const;
type S = (typeof SECTIONS)[number][0];

// Other apps Mesh connects to. This build only syncs LinkedIn, on your Mac; the rest are listed so it's clear
// what isn't connected rather than pretending they are.
const OTHER = ["Google Contacts", "Gmail", "Google Calendar", "Address Book (CardDAV)", "CSV import", "LinkedIn CSV export", "X (Twitter)", "Facebook", "Instagram"];

export default async function Settings({ searchParams }: { searchParams: Promise<{ s?: string }> }) {
  const sp = await searchParams;
  const s: S = SECTIONS.some(([k]) => k === sp.s) ? (sp.s as S) : "general";
  const { userId } = await currentUser();
  const [prefs, run, me] = await Promise.all([
    loadPrefs(userId),
    loadRunPanel(userId),
    one<{ email: string | null; created_at: Date | null }>(await db(), "select email, created_at from auth.users where id = $1", [userId]),
  ]);
  const name = run.linkedin.name ?? me?.email ?? "You";
  return (
    <Shell section="settings">
      <div className="set-scrim">
        <div className="set" role="dialog" aria-label="Settings">
          <div className="set-nav">
            <div className="set-me">
              <span className="me big">{name.trim()[0]?.toUpperCase()}</span>
              <span style={{ minWidth: 0 }}>
                <b>{name}</b>
                <small>{me?.email}</small>
              </span>
            </div>
            {SECTIONS.map(([k, l, ic]) => (
              <Link key={k} href={`/settings?s=${k}`} aria-current={s === k ? "page" : undefined} className="set-item">
                <span className="set-ic">{ic}</span>
                {l}
              </Link>
            ))}
            <div className="cap" style={{ margin: "20px 8px 8px" }}>Workspace</div>
            <Link href="/runs" className="set-item">
              <span className="set-ic">{Icon.runs(16)}</span>Sync &amp; limits
            </Link>
            <div style={{ flex: 1 }} />
            <form action={logout}>
              <button className="set-out cap">{Icon.logout(14)} Sign out</button>
            </form>
          </div>
          <div className="set-main">
            <CloseSettings />
            <h2>{SECTIONS.find(([k]) => k === s)![1]}</h2>
            {s === "general" && (
              <>
                <h5 className="cap">Signed in as</h5>
                <div className="set-card">
                  <div className="set-line">
                    <span>{me?.email ?? "—"}</span>
                    <span className="small muted">{me?.created_at ? `since ${agoText(me.created_at)}` : ""}</span>
                  </div>
                  <div className="set-line">
                    <span className="small muted">Signs out this browser. The other one signs out every browser and the Mac app.</span>
                    <span style={{ display: "flex", gap: 8, flex: "none" }}>
                      <form action={logout}>
                        <button className="btn ghost">Sign out</button>
                      </form>
                      <form action={logoutEverywhere}>
                        <button className="btn ghost">Sign out everywhere</button>
                      </form>
                    </span>
                  </div>
                </div>
                <h5 className="cap">Show in sidebar</h5>
                <div className="set-card">
                  <div className="set-line">
                    <span>Notes</span>
                    <PrefToggle name="showNotes" on={prefs.showNotes} label="Show Notes in the sidebar" />
                  </div>
                  <div className="set-line">
                    <span>Founder watch</span>
                    <PrefToggle name="showFounderWatch" on={prefs.showFounderWatch} label="Show Founder watch in the sidebar" />
                  </div>
                </div>
                <h5 className="cap">Reminders</h5>
                <div className="set-card">
                  <div className="set-line">
                    <span>Default reminder time</span>
                    <ReminderTime value={prefs.reminderTime} />
                  </div>
                  <p className="small muted" style={{ margin: "4px 0 0" }}>Reminders you set from a row or a note come due at this time of day.</p>
                </div>
              </>
            )}
            {s === "integrations" && (
              <>
                <h5 className="cap">Connected</h5>
                <div className="set-card">
                  <div className="set-line">
                    <span style={{ display: "flex", gap: 10, alignItems: "center", minWidth: 0 }}>
                      <AppMark app="linkedin" />
                      <span style={{ minWidth: 0 }}>
                        LinkedIn{run.linkedin.name ? ` · ${run.linkedin.name}` : ""}
                        {run.linkedin.handle && <small className="muted" style={{ display: "block" }}>@{run.linkedin.handle} · synced through the Mac app</small>}
                      </span>
                    </span>
                    <span className="state small" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                      <span className={`sdot ${ACCOUNT_STATE[run.linkedin.state].tone}`} />
                      {ACCOUNT_STATE[run.linkedin.state].label}
                    </span>
                  </div>
                  <div className="set-line">
                    <span className="small muted">
                      {run.connectionsSynced.toLocaleString()} of {(run.connectionsTotal ?? run.contacts).toLocaleString()} connections imported · daily limit {run.dailyCap}
                    </span>
                    <Link className="tlink blue" href="/runs#accounts">Manage</Link>
                  </div>
                  {run.linkedin.name && (
                    <div className="set-line">
                      <span className="small muted">Use a different LinkedIn account</span>
                      <SwitchAccountButton current={run.linkedin.name} />
                    </div>
                  )}
                </div>
                <h5 className="cap">Not available in this build</h5>
                <div className="set-card">
                  {OTHER.map((o) => (
                    <div className="set-line dim" key={o}>
                      <span>{o}</span>
                      <span className="cap">Not connected</span>
                    </div>
                  ))}
                </div>
                <h5 className="cap">Ask</h5>
                <div className="set-card">
                  <div className="set-line">
                    <span>Claude for the Ask page</span>
                    <span className="cap">{env().ANTHROPIC_API_KEY ? "On" : "Off · set ANTHROPIC_API_KEY"}</span>
                  </div>
                </div>
              </>
            )}
            {s === "appearance" && (
              <>
                <h5 className="cap">Theme</h5>
                <div className="set-card">
                  <div className="set-line">
                    <span>Color scheme</span>
                    <ThemeChoice />
                  </div>
                </div>
              </>
            )}
            {s === "shortcuts" && (
              <div className="set-card">
                {SHORTCUTS.map(([keys, what]) => (
                  <div className="set-line" key={what}>
                    <span>{what}</span>
                    <span className="keys">
                      {keys.map((k, i) => (
                        <span key={i} className="kbd">{k}</span>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {s === "about" && (
              <div className="set-card">
                <p style={{ margin: 0, lineHeight: "21px" }}>
                  SapienOs keeps your LinkedIn network up to date. Your connections and their profiles are fetched by the Mac app,
                  signed in to LinkedIn on this Mac, a few a minute within a daily limit. Everything is stored on this computer.
                </p>
                <div className="set-line" style={{ marginTop: 12 }}>
                  <span className="small muted">Version</span>
                  <span className="small">0.4.0</span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </Shell>
  );
}

export const dynamic = "force-dynamic";
