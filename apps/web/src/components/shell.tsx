import Link from "./nav";
import { fmtDate, fmtTime, fmtWhen, startOfDay, userTimeZone } from "@/lib/time";
import { currentUser } from "@/lib/auth";
import { loadActivity, loadGroups, loadPrefs } from "@/lib/crm";
import { db, one } from "@/lib/db";
import { loadFeed, loadNavCounts, loadRunPanel } from "@/lib/feed";
import { RunControls } from "./client";
import { isAdminEmail } from "@/lib/admin";
import { Avatar, ago, agoText } from "./ui";
import { SIGNAL_LABEL } from "@mesh/core";

import { setDisplayZone } from "@/lib/display-zone";
import { ShellView, type Section, type ShellData } from "./shell-view";
import { runStatus } from "@/lib/feed-model";
import { RunStripView } from "./home-view";
export type { Section };

// The app's frame on the server: loads the sidebar's data and draws it with ShellView (shared with the Mac app).
export async function Shell({
  section,
  group,
  panel,
  children,
}: {
  section: Section;
  group?: string; // "starred", "founder" or a group id
  panel?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { userId } = await currentUser();
  // Saves the browser's time zone if it changed, and shows this page's dates in it (lib/display-zone.ts).
  setDisplayZone(await userTimeZone(userId));
  const d = await db();
  const [counts, feed, run, me, notes, groups, prefs, activity] = await Promise.all([
    loadNavCounts(userId),
    loadFeed(userId),
    loadRunPanel(userId),
    one<{ email: string | null }>(d, "select email from auth.users where id = $1", [userId]),
    one<{ n: number }>(d, "select count(*)::int as n from contact_notes where user_id = $1", [userId]),
    loadGroups(userId),
    loadPrefs(userId),
    loadActivity(userId),
  ]);
  const data: ShellData = {
    email: me?.email ?? null,
    admin: isAdminEmail(me?.email),
    feedOpen: feed.filter((i) => !i.done).length,
    counts,
    notes: notes?.n ?? 0,
    groups,
    prefs,
    linkedin: { name: run.linkedin.name, handle: run.linkedin.handle, state: run.linkedin.state },
    activity,
  };
  return (
    <ShellView section={section} group={group} panel={panel} data={data}>
      {children}
    </ShellView>
  );
}

// ───────────── today's run ─────────────

export async function RunStrip() {
  const { userId } = await currentUser();
  const run = await loadRunPanel(userId);
  return <RunStripView run={run} />;
}

const days = (n: number) => (n === 1 ? "1 day" : `${n.toLocaleString()} days`);

export async function RunPanelView({ full }: { full?: boolean }) {
  const { userId } = await currentUser();
  const [run, counts] = await Promise.all([loadRunPanel(userId), loadNavCounts(userId)]);
  const headlineFounders = counts.founders;
  const donePct = run.profilesTotal ? Math.floor((run.profilesDone / run.profilesTotal) * 1000) / 10 : 0;
  const faster = [100, 150, 300, 400, 500].filter((n) => n > run.dailyCap && n <= run.maxDailyCap);
  const remaining = run.profilesTotal - run.profilesDone;
  const st = runStatus(run);
  const max = Math.max(1, ...run.byType.map((t) => t.count));
  // A 24-hour track (midnight to midnight in the user's time zone) with a tick for every full profile fetched
  // today and a line at now.
  const dayStart = startOfDay(run.timeZone);
  const pct = (d: Date) => `${(((d.getTime() - dayStart.getTime()) / 86_400_000) * 100).toFixed(2)}%`;
  return (
    <div className="panel" style={full ? { maxWidth: "none" } : undefined}>
      <section className="pane">
        <div className="cap">
          <span>Today&apos;s run</span>
          <span>Your connections</span>
        </div>
        <div className="big">
          <b>{run.fetchedToday}</b>
          <span>/ {run.dailyCap} profiles</span>
        </div>
        <div className={`status ${st.paused ? "paused" : ""}`}>
          <span className="pulse" />
          {st.text}
        </div>
        <div className="track" role="img" aria-label={`${run.fetchTimesToday.length} profiles fetched today`}>
          {run.fetchTimesToday.map((t, i) => (
            <span key={i} className="tick" style={{ left: pct(new Date(t)) }} />
          ))}
          <span className="nowline" style={{ left: pct(new Date()) }} title="Now" />
        </div>
        <div className="ticks">
          <span>12 AM</span>
          <span>6 AM</span>
          <span>12 PM</span>
          <span>6 PM</span>
        </div>
        <div className="overall">
          <div className="overall-h">
            <span className="cap">All profiles</span>
            <span>
              <b>{run.profilesDone.toLocaleString()}</b> of {run.profilesTotal.toLocaleString()} · {donePct}%
            </span>
          </div>
          <div className="obar" role="progressbar" aria-valuemin={0} aria-valuemax={run.profilesTotal} aria-valuenow={run.profilesDone}>
            <i style={{ width: `${Math.max(donePct, run.profilesDone ? 0.5 : 0)}%` }} />
          </div>
          <div className="overall-eta">
            {run.eta === null
              ? "Every full profile is fetched."
              : run.eta.days === 0
                ? `Done today, around ${fmtTime(run.eta.finishOn, run.timeZone)}`
                : `About ${days(run.eta.days)} to go · done around ${fmtDate(run.eta.finishOn, run.timeZone)} at ${run.dailyCap} a day`}
          </div>
          {run.eta && run.eta.days > 0 && faster.length > 0 && (
            <div className="overall-alt">
              {faster.map((n) => `${days(Math.ceil(remaining / n))} at ${n} a day`).join(" · ")}
            </div>
          )}
        </div>
        <div className="kv">
          <div>
            <span>Daily limit</span>
            <span>
              {run.dailyCap} profiles{" "}
              <Link className="tlink blue" href="/runs#limit">
                Change
              </Link>
            </span>
          </div>
          <div>
            <span>Pace</span>
            <span>{run.pace}</span>
          </div>
          <div>
            <span>Waiting</span>
            <span>{run.queued} profiles</span>
          </div>
          <div>
            <span>Connections</span>
            <span>
              {run.connectionsTotal ?? run.contacts} · synced {run.lastConnectionsSync ? agoText(run.lastConnectionsSync) : "not yet"}
            </span>
          </div>
          <div>
            <span>Changes found today</span>
            <span>{run.changesToday} signals</span>
          </div>
        </div>
        <RunControls paused={run.userPaused} linkedInPaused={Boolean(run.pausedUntil)} />
      </section>
      <section className="pane">
        <div className="cap">
          <span>Founder watch</span>
          <Link className="tlink blue" href="/?filter=founder">
            Filter feed →
          </Link>
        </div>
        <div className="plist">
          {run.founders.length === 0 && (
            <span className="small muted" style={{ padding: "6px 0" }}>
              No one has left a role or started something since their last check.{" "}
              {headlineFounders > 0 && (
                <Link className="blue-l" href="/groups/founder">
                  {headlineFounders} {headlineFounders === 1 ? "person mentions" : "people mention"} founding something in their headline →
                </Link>
              )}
            </span>
          )}
          {run.founders.map((f) => (
            <Link key={f.key} href={`/people/${f.person.id}`} style={{ display: "grid", gridTemplateColumns: "22px minmax(0,1fr) auto", gap: 10, alignItems: "center", padding: "7px 0" }}>
              <Avatar name={f.person.name} avatarId={f.person.avatarId} size={22} />
              <span style={{ minWidth: 0 }}>
                <b>{f.person.name}</b>
                <small>
                  {f.signal.type === "left"
                    ? `Left ${f.signal.from?.company ?? "a role"}`
                    : f.signal.to
                      ? `Now ${f.signal.to.role ?? ""} @ ${f.signal.to.company}`
                      : "Headline mentions a new venture"}
                </small>
              </span>
              <span className="ago">{ago(f.at)}</span>
            </Link>
          ))}
        </div>
      </section>
      <section className="pane" style={{ borderBottom: 0 }}>
        <div className="cap">
          <span>Signals this week</span>
          <span>by type</span>
        </div>
        <div className="plist bars">
          {run.byType.map((t) => (
            <Link key={t.type} href={`/?filter=${t.type}`} style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 80px 18px", gap: 10, alignItems: "center", padding: "7px 0" }}>
              <b>{SIGNAL_LABEL[t.type]}</b>
              <span className="bar">
                <i style={{ width: `${(t.count / max) * 100}%` }} />
              </span>
              <span>{t.count}</span>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
