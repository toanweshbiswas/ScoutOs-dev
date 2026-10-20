import { changeDailyCap, logout, pairExtension, toggleAutoRefresh } from "../actions";
import { CollapseButton, SwitchAccountButton } from "@/components/client";
import { AutoRefresh, PairButton } from "@/components/forms";
import { RunPanelView, Shell } from "@/components/shell";
import { ACCOUNT_STATE, AppMark, agoText } from "@/components/ui";
import { currentUser } from "@/lib/auth";
import { linkedInSettings } from "@/lib/contacts";
import { mockVoyager } from "@/lib/env";
import { loadRunPanel } from "@/lib/feed";
import { db } from "@/lib/db";
import { recheckSummary } from "@/lib/recheck";
import { pauseLabel } from "@/lib/settings";

export default async function Runs() {
  const { userId } = await currentUser();
  const [run, { devices, account }, rechecks] = await Promise.all([loadRunPanel(userId), linkedInSettings(userId), db().then((d) => recheckSummary(d, userId))]);
  return (
    <Shell section="runs">
      <AutoRefresh active={run.syncing || run.queued > 0} everyMs={10000} />
      <header className="hdr">
        <CollapseButton open />
        <h1>Sync &amp; settings</h1>
      </header>
      {mockVoyager() && (
        <div className="notice">
          <b>Dev mode:</b> fetching uses local test data, not linkedin.com.
        </div>
      )}
      <RunPanelView full />
      <div className="panel" style={{ maxWidth: "none" }}>
        <section className="pane" id="accounts">
          <div className="cap">
            <span>Connected accounts</span>
            <SwitchAccountButton current={account?.bound_slug ? `${account.bound_name ?? ""} (@${account.bound_slug})`.trim() : null} />
          </div>
          <div className="acctcard">
            <AppMark app="linkedin" size={36} />
            <div style={{ minWidth: 0 }}>
              <div>
                <b>LinkedIn</b>
                {run.linkedin.handle ? (
                  <>
                    {" "}· {run.linkedin.name ?? run.linkedin.handle}{" "}
                    <a className="muted" href={run.linkedin.profileUrl ?? "#"} target="_blank" rel="noopener noreferrer">
                      @{run.linkedin.handle}
                    </a>
                  </>
                ) : (
                  <span className="muted"> · no account linked</span>
                )}
              </div>
              <div className="meta">
                {run.linkedin.linkedAt && <>Linked {agoText(run.linkedin.linkedAt)} · </>}
                {run.linkedin.devices.some((dv) => dv.matches)
                  ? `via ${run.linkedin.devices.filter((dv) => dv.matches).map((dv) => dv.label).join(" and ")}`
                  : run.linkedin.devices.length
                    ? "no device signed in to this account"
                    : "no Mac app or extension connected"}
                {run.linkedin.devices
                  .filter((dv) => !dv.matches)
                  .map((dv) => (
                    <div key={dv.label + (dv.signedInAs ?? "")} className="warnc">
                      {dv.label} ignored: {dv.signedInAs ? `signed in to LinkedIn as ${dv.signedInAs}` : "hasn't reported its LinkedIn account (old version)"}
                    </div>
                  ))}
              </div>
              {!run.linkedin.handle && (
                <div className="meta">
                  {account?.rejected_slug ? (
                    <>
                      Devices still signed in as <b>@{account.rejected_slug}</b> are ignored: sign in to the right account (Mac app: menu bar → Sign
                      out of LinkedIn, then Sign in to LinkedIn).
                    </>
                  ) : (
                    <>The first device that syncs links its LinkedIn account here. Sign in to the right account in the Mac app first.</>
                  )}
                </div>
              )}
            </div>
            <span className={`state ${ACCOUNT_STATE[run.linkedin.state].tone === "ok" ? "okc" : ACCOUNT_STATE[run.linkedin.state].tone === "warn" ? "warnc" : "err"}`}>
              <span className={`sdot ${ACCOUNT_STATE[run.linkedin.state].tone}`} />
              {ACCOUNT_STATE[run.linkedin.state].label}
            </span>
          </div>
        </section>
        <section className="pane">
          <div className="cap">
            <span>Connection</span>
            <span>Mac app or Chrome extension</span>
          </div>
          <div style={{ marginTop: 10 }}>
            <PairButton pair={pairExtension} />
          </div>
          {devices.length > 0 && (
            <div className="devices">
              {devices.map((d) => {
                const wrong = account?.bound_slug && d.linkedin_slug && d.linkedin_slug !== account.bound_slug;
                return (
                  <div key={d.id}>
                    <span>
                      {d.label ?? "Device"}
                      {d.linkedin_slug ? (
                        <span className={wrong ? "warnc" : "muted"}>
                          {" "}· signed in as {d.linkedin_name ?? d.linkedin_slug} (@{d.linkedin_slug})
                          {wrong ? " · different account, not syncing" : ""}
                        </span>
                      ) : (
                        <span className="muted"> · LinkedIn account not reported yet</span>
                      )}
                    </span>
                    <span className="muted">last seen {agoText(d.last_seen_at)}</span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
        <section className="pane">
          <div className="cap">
            <span>Re-checks</span>
            <span>{rechecks.dueNow} due now</span>
          </div>
          <p className="small muted" style={{ lineHeight: "19px", maxWidth: "62ch", margin: "8px 0 0" }}>
            Profiles are fetched again on a schedule so job and headline changes reach your feed. Re-checks share the daily limit; the
            people who matter most go first.
          </p>
          <div className="kv">
            {rechecks.tiers.map((t) => (
              <div key={t.tier}>
                <span>
                  {t.label} · every {t.everyDays} days
                </span>
                <span>
                  {t.people} people{t.due ? ` · ${t.due} due` : ""}
                </span>
              </div>
            ))}
          </div>
        </section>
        <section className="pane" id="limit">
          <div className="cap">
            <span>Full profiles</span>
          </div>
          <div className="kv">
            <div>
              <span>Daily limit</span>
              <span style={{ display: "flex", gap: 4, flexWrap: "wrap", justifyContent: "flex-end" }}>
                {[20, 40, 60, 100, 150, 200, 300]
                  .filter((n) => n <= run.maxDailyCap)
                  .map((n) => (
                    <form key={n} action={changeDailyCap.bind(null, n)} style={{ display: "inline" }}>
                      <button className={`tlink${n === run.dailyCap ? " blue" : ""}`} aria-pressed={n === run.dailyCap}>
                        {n}
                      </button>
                    </form>
                  ))}
              </span>
            </div>
          </div>
          <p className="small muted" style={{ margin: "6px 0 0" }}>
            Why a limit: every full profile is a profile view on your own LinkedIn account. Viewing hundreds a day looks automated to
            LinkedIn, which first asks the app to slow down and can then restrict the account. {run.dailyCap} a day is the cautious
            default; {run.maxDailyCap} is the most this app allows. Lower is safer. Re-checks and first-time fetches both count toward it,
            and it resets at {new Date(Date.UTC(2000, 0, 1)).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} your time.
          </p>
          <form action={toggleAutoRefresh.bind(null, !run.autoRefresh)} className="kv">
            <div>
              <span>Fetch experience, education and About for every connection</span>
              <button className="tlink blue">{run.autoRefresh ? "On · turn off" : "Off · turn on"}</button>
            </div>
          </form>
        </section>
        <section className="pane" style={{ borderBottom: 0 }}>
          <div className="cap">
            <span>How fetching stays safe</span>
          </div>
          <p className="small muted" style={{ lineHeight: "19px", maxWidth: "62ch" }}>
            Everything runs on your own computer with your own LinkedIn login, one profile at a time, {run.pace}, at most {run.dailyCap} a
            day. When LinkedIn throttles or refuses a request, fetching pauses for {pauseLabel()}, and nothing already saved is
            overwritten. LinkedIn&apos;s user agreement doesn&apos;t allow automated access, so accounts can still be
            restricted.
          </p>
        </section>
        <section className="pane" style={{ borderBottom: 0 }}>
          <div className="cap">
            <span>This app</span>
          </div>
          <form action={logout} style={{ marginTop: 10 }}>
            <button className="tlink">Sign out of Connection Signals</button>
          </form>
        </section>
      </div>
    </Shell>
  );
}

export const dynamic = "force-dynamic";
