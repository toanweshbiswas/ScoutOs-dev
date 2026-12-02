import { Suspense } from "react";
import Link from "./nav";
import { GROUP_COLORS, type GroupColor } from "@/lib/people-model";
import type { ConnectedAccount } from "@/lib/feed";
import { CollapseButton, NavLink, NavSearch, NewGroupButton, RestoreCollapsed, Toaster } from "./client";
import { AccountMenu, CreateMenu, Shortcuts, WorkspaceMenu } from "./crm-client";
import { LinkedInSignInBanner } from "./forms";
import { LocalDataStatus } from "./local-data";
import { ACCOUNT_STATE, AppMark, Icon, ago, bucket } from "./ui";

// The app's frame, drawn the same way from the server's data (components/shell.tsx) and from the Mac app's
// on-device copy (components/mac/shell.tsx). No database or server-only code here.

export type Section = "home" | "people" | "notes" | "runs" | "search" | "ask" | "group" | "settings";

const VERSION = "0.4.0";

export interface ShellData {
  email: string | null;
  admin: boolean;
  feedOpen: number; // open items on Home (the dot)
  counts: { people: number; starred: number; founders: number; between: number; alumni: number };
  notes: number;
  groups: { id: string; name: string; color: GroupColor; members: number }[];
  prefs: { showNotes: boolean; showFounderWatch: boolean };
  linkedin: { name: string | null; handle: string | null; state: ConnectedAccount["state"] };
  activity: { key: string; at: Date; text: string; via: string }[];
}

// Mesh's three columns: a 248px nav · the main column · a right panel that shows whatever is selected
// (a person preview, or a person's sources on their own page), with the account menu in its corner.
// Under 1100px the panel hides; under 700px the nav becomes a bottom tab bar.
export function ShellView({
  section,
  group,
  panel,
  data,
  children,
}: {
  section: Section;
  group?: string; // "starred", "founder" or a group id
  panel?: React.ReactNode;
  data: ShellData;
  children: React.ReactNode;
}) {
  const { counts, prefs, linkedin, email } = data;
  const first = linkedin.name?.split(" ")[0];
  const workspace = first ? `${first}'s Workspace` : (email ?? "My workspace");
  const unread = data.activity.filter((a) => Date.now() - a.at.getTime() < 2 * 86_400_000).length;
  const acct = ACCOUNT_STATE[linkedin.state];

  return (
    <>
      <div className="app" id="app">
        <RestoreCollapsed />
        <Shortcuts />
        <nav aria-label="Workspace">
          <div className="nav-top">
            <CollapseButton />
          </div>
          <WorkspaceMenu workspace={workspace} email={email} admin={data.admin} />
          <Suspense>
            <NavSearch />
          </Suspense>
          <div className="nlist">
            <NavLink href="/" current={section === "home"}>
              {Icon.home()}Home{data.feedOpen > 0 && <span className="dot" />}
            </NavLink>
            <NavLink href="/people" current={section === "people" && !group}>
              {Icon.people()}People<span className="ct">{counts.people.toLocaleString()}</span>
            </NavLink>
            {prefs.showNotes && (
              <NavLink href="/notes" current={section === "notes"}>
                {Icon.notes()}Notes{data.notes ? <span className="ct">{data.notes}</span> : null}
              </NavLink>
            )}
          </div>
          <div className="ghead">
            <span className="cap">Groups</span>
            <NewGroupButton />
          </div>
          <div className="nlist">
            <NavLink href="/groups/starred" current={group === "starred"}>
              <span style={{ color: "var(--fg)" }}>{Icon.starFill()}</span>Starred<span className="ct">{counts.starred}</span>
            </NavLink>
            {prefs.showFounderWatch && (
              <NavLink href="/groups/founder" current={group === "founder"}>
                <span style={{ color: "var(--tag-fg)" }}>{Icon.flame()}</span>Founder watch<span className="ct">{counts.founders}</span>
              </NavLink>
            )}
            <NavLink href="/groups/between" current={group === "between"}>
              <span style={{ color: "var(--fg-2)" }}>{Icon.logout(14)}</span>Between roles<span className="ct">{counts.between}</span>
            </NavLink>
            <NavLink href="/groups/alumni" current={group === "alumni"}>
              <span style={{ color: "var(--tag-fg)" }}>{Icon.spark(14)}</span>Elite alumni<span className="ct">{counts.alumni}</span>
            </NavLink>
            {data.groups.map((g) => (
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
              title={`LinkedIn · ${linkedin.name ?? "not linked"}${linkedin.handle ? ` (@${linkedin.handle})` : ""} · ${acct.label}`}
            >
              <AppMark app="linkedin" />
              <span style={{ minWidth: 0, display: "grid" }}>
                <span className="acct-name">{linkedin.name ?? "LinkedIn"}</span>
                <span className="acct-sub">{linkedin.handle ? `@${linkedin.handle}` : acct.label}</span>
              </span>
              <span className={`sdot ${acct.tone}`} aria-label={acct.label} />
            </Link>
          </div>
          <div className="nav-spacer" />
          <LocalDataStatus />
          <div className="nav-foot">
            <CreateMenu />
            <Link href="/ask" className={`settings${section === "ask" ? " on" : ""}`} title="Ask about your network (G then A)" aria-label="Ask">
              {Icon.spark(19)}
            </Link>
          </div>
        </nav>
        <main id="main">
          <LinkedInSignInBanner state={linkedin.state} />
          {children}
        </main>
        <aside aria-label="Details">
          <AccountMenu
            initial={(linkedin.name ?? email ?? "?").trim()[0]?.toUpperCase() ?? "?"}
            unread={unread}
            version={VERSION}
            activity={data.activity.map((a) => ({ key: a.key, at: `${ago(a.at)} ago`, text: a.text, via: a.via, group: bucket(a.at) }))}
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
