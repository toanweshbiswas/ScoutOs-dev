import Link from "next/link";
import { Suspense } from "react";
import { newGroup } from "@/app/actions";
import { currentUser } from "@/lib/auth";
import { GROUP_COLORS, loadActivity, loadGroups, loadPrefs } from "@/lib/crm";
import { db, one } from "@/lib/db";
import { loadFeed, loadPeople, loadRunPanel } from "@/lib/feed";
import { CollapseButton, NavLink, NavSearch, RestoreCollapsed, RunControls, Toaster } from "./client";
import { AccountMenu, CreateMenu, Shortcuts, WorkspaceMenu } from "./crm-client";
import { isAdminEmail } from "@/lib/admin";
import { LinkedInSignInBanner } from "./forms";
import { ACCOUNT_STATE, AppMark, Avatar, Icon, ago, agoText, bucket } from "./ui";
import { SIGNAL_LABEL } from "@mesh/core";

export type Section = "home" | "people" | "notes" | "runs" | "search" | "ask" | "group" | "settings";

const VERSION = "0.4.0";

// Mesh's three columns: a 248px nav · the main column · a right panel that shows whatever is selected
// (a person preview, or a person's sources on their own page), with the account menu in its corner.
// Under 1100px the panel hides; under 700px the nav becomes a bottom tab bar.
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
  const d = await db();
  const [people, feed, run, me, notes, groups, prefs, activity] = await Promise.all([
    loadPeople(userId),
    loadFeed(userId),
    loadRunPanel(userId),
    one<{ email: string | null }>(d, "select email from auth.users where id = $1", [userId]),
    one<{ n: number }>(d, "select count(*)::int as n from contact_notes where user_id = $1", [userId]),
    loadGroups(userId),
    loadPrefs(userId),
    loadActivity(userId),
  ]);
  const open = feed.filter((i) => !i.done).length;
  const starred = people.filter((p) => p.starred).length;
  const founders = people.filter((p) => p.founder).length;
  const first = run.linkedin.name?.split(" ")[0];
  const workspace = first ? `${first}'s Workspace` : (me?.email ?? "My workspace");
  const unread = activity.filter((a) => Date.now() - a.at.getTime() < 2 * 86_400_000).length;

  return (
    <>
      <div className="app" id="app">
        <RestoreCollapsed />
        <Shortcuts />
        <nav aria-label="Workspace">
          <div className="nav-top">
            <CollapseButton />
          </div>
          <WorkspaceMenu workspace={workspace} email={me?.email ?? null} admin={isAdminEmail(me?.email)} />
          <Suspense>
            <NavSearch />
          </Suspense>
          <div className="nlist">
            <NavLink href="/" current={section === "home"}>
              {Icon.home()}Home{open > 0 && <span className="dot" />}
            </NavLink>
            <NavLink href="/people" current={section === "people" && !group}>
              {Icon.people()}People<span className="ct">{people.length.toLocaleString()}</span>
            </NavLink>
            {prefs.showNotes && (
              <NavLink href="/notes" current={section === "notes"}>
                {Icon.notes()}Notes{notes?.n ? <span className="ct">{notes.n}</span> : null}
              </NavLink>
            )}
          </div>
          <div className="ghead">
            <span className="cap">Groups</span>
            <form action={newGroup}>
              <button className="ib" title="New group" aria-label="New group">
                {Icon.plus(14)}
              </button>
            </form>
          </div>
          <div className="nlist">
            <NavLink href="/groups/starred" current={group === "starred"}>
              <span style={{ color: "var(--fg)" }}>{Icon.starFill()}</span>Starred<span className="ct">{starred}</span>
            </NavLink>
            {prefs.showFounderWatch && (
              <NavLink href="/groups/founder" current={group === "founder"}>
                <span style={{ color: "var(--tag-fg)" }}>{Icon.flame()}</span>Founder watch<span className="ct">{founders}</span>
              </NavLink>
            )}
            {groups.map((g) => (
              <NavLink key={g.id} href={`/groups/${g.id}`} current={group === g.id}>
                <span className="gdot" style={{ background: GROUP_COLORS[g.color] }} />
                <span className="gn">{g.name}</span>
                <span className="ct">{g.members || ""}</span>
              </NavLink>
            ))}
          </div>
          <div className="ghead">
            <span className="cap">Connected accounts</span>
          </div>
          <div className="nlist">
            <Link
              className="nitem acct"
              href="/settings?s=integrations"
              title={`LinkedIn · ${run.linkedin.name ?? "not linked"}${run.linkedin.handle ? ` (@${run.linkedin.handle})` : ""} · ${ACCOUNT_STATE[run.linkedin.state].label}`}
            >
              <AppMark app="linkedin" />
              <span style={{ minWidth: 0, display: "grid" }}>
                <span className="acct-name">{run.linkedin.name ?? "LinkedIn"}</span>
                <span className="acct-sub">{run.linkedin.handle ? `@${run.linkedin.handle}` : ACCOUNT_STATE[run.linkedin.state].label}</span>
              </span>
              <span className={`sdot ${ACCOUNT_STATE[run.linkedin.state].tone}`} aria-label={ACCOUNT_STATE[run.linkedin.state].label} />
            </Link>
          </div>
          <div className="nav-spacer" />
          <div className="nav-foot">
            <CreateMenu />
            <Link href="/ask" className={`settings${section === "ask" ? " on" : ""}`} title="Ask about your network (G then A)" aria-label="Ask">
              {Icon.spark(19)}
            </Link>
          </div>
        </nav>
        <main id="main">
          <LinkedInSignInBanner state={run.linkedin.state} />
          {children}
        </main>
        <aside aria-label="Details">
          <AccountMenu
            initial={(run.linkedin.name ?? me?.email ?? "?").trim()[0]?.toUpperCase() ?? "?"}
            unread={unread}
            version={VERSION}
            activity={activity.map((a) => ({ key: a.key, at: `${ago(a.at)} ago`, text: a.text, via: a.via, group: bucket(a.at) }))}
          />
          {panel ?? <div className="pp-empty" />}
        </aside>
      </div>
      <div className="tabbar" role="navigation" aria-label="Sections">
        {(
          [
            ["/", "home", "Home", Icon.home()],
            ["/people", "people", "People", Icon.people()],
            ["/ask", "ask", "Ask", Icon.spark(17)],
            ["/search", "search", "Search", Icon.search()],
          ] as const
        ).map(([href, key, label, icon]) => (
          <Link key={key} href={href} aria-current={section === key ? "page" : "false"}>
            {icon}
            {label}
          </Link>
        ))}
      </div>
      <Toaster />
    </>
  );
}

// ───────────── today's run ─────────────

function runStatus(run: Awaited<ReturnType<typeof loadRunPanel>>): { text: string; paused: boolean } {
  if (run.userPaused) return { text: "Paused until you resume", paused: true };
  if (run.status === "needs_auth") return { text: "Signed out of LinkedIn: sign in again in the app", paused: true };
  if (run.pausedUntil) return { text: `LinkedIn asked us to slow down · resumes ${run.pausedUntil.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`, paused: true };
  if (run.status === "disconnected") return { text: "LinkedIn not connected: see Connect LinkedIn above", paused: true };
  if (run.syncing) return { text: `Importing connections · ${run.connectionsSynced}${run.connectionsTotal ? ` of ${run.connectionsTotal}` : ""}`, paused: false };
  if (run.fetchedToday >= run.dailyCap) return { text: "Daily limit reached · continues tomorrow", paused: true };
  if (run.queued > 0) return { text: `Fetching full profiles · ${run.pace} · ${run.queued} waiting`, paused: false };
  return { text: "Up to date", paused: false };
}

export async function RunStrip() {
  const { userId } = await currentUser();
  const run = await loadRunPanel(userId);
  const st = runStatus(run);
  return (
    <div className="runstrip">
      <div className="big" style={{ margin: 0 }}>
        <b style={{ fontSize: 20 }}>{run.fetchedToday}</b>
        <span>/ {run.dailyCap} today</span>
      </div>
      <div className={`status ${st.paused ? "paused" : ""}`} style={{ margin: 0 }}>
        <span className="pulse" />
        {st.text}
      </div>
    </div>
  );
}

const days = (n: number) => (n === 1 ? "1 day" : `${n.toLocaleString()} days`);
const fmtDay = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });

export async function RunPanelView({ full }: { full?: boolean }) {
  const { userId } = await currentUser();
  const [run, people] = await Promise.all([loadRunPanel(userId), loadPeople(userId)]);
  const headlineFounders = people.filter((p) => p.founder).length;
  const donePct = run.profilesTotal ? Math.floor((run.profilesDone / run.profilesTotal) * 1000) / 10 : 0;
  const faster = [100, 150, 300].filter((n) => n > run.dailyCap && n <= run.maxDailyCap);
  const remaining = run.profilesTotal - run.profilesDone;
  const st = runStatus(run);
  const max = Math.max(1, ...run.byType.map((t) => t.count));
  // A 24-hour track with a tick for every full profile fetched today and a line at now.
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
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
                ? `Done today, around ${run.eta.finishOn.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
                : `About ${days(run.eta.days)} to go · done around ${fmtDay(run.eta.finishOn)} at ${run.dailyCap} a day`}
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
