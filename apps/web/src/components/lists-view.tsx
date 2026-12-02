import Link from "./nav";
import { CollapseButton, RowLink, SearchForm } from "./client";
import { BulkBar, GroupAddPeople, GroupCadence, GroupColors, GroupDelete, GroupMemberRemove, GroupName, SortMenu } from "./crm-client";
import { FeedList } from "./feed-list";
import { PersonRowView, SORTS, parseSort, sortPeople } from "./people";
import { Avatar, Icon, ago, monthYear } from "./ui";
import type { FeedItem } from "@/lib/feed-model";
import { CADENCES, GROUP_COLORS, searchPeople, type GroupColor, type NoteRow, type PersonRow } from "@/lib/people-model";
import { withSel } from "@/lib/urls";

// Notes, Search and a group, drawn the same way from the server's data (their pages in app/) and from the Mac
// app's on-device copy (components/mac/screens.tsx). No database or server-only code here.

// ───────────── notes ─────────────

export function notesSel(notes: NoteRow[], sel?: string) {
  const id = sel && notes.some((n) => n.id === sel) ? sel : notes[0]?.id;
  return notes.find((n) => n.id === id);
}

export function NotesMain({ notes, sel }: { notes: NoteRow[]; sel?: string }) {
  return (
    <>
      <header className="hdr">
        <CollapseButton open />
        <h1>Notes</h1>
      </header>
      <div className="sec">
        <span className="cap">
          {notes.length} {notes.length === 1 ? "note" : "notes"}
        </span>
      </div>
      {notes.length === 0 ? (
        <div className="empty">
          <b>No notes yet</b>Open someone&apos;s page and write in the box at the top of their timeline. Notes show up here too.
        </div>
      ) : (
        notes.map((n) => (
          <RowLink key={n.id} href={`/people/${n.person.id}`} previewHref={withSel("/notes", {}, n.id)} selected={n.id === sel} className="prow note-row">
            <Avatar name={n.person.name} avatarId={n.person.avatarId} size={22} />
            <span style={{ minWidth: 0 }}>
              <span className="nm">
                <b>{n.person.name}</b>
              </span>
              <span className="hd" style={{ display: "block" }}>
                {n.body.replace(/\s+/g, " ")}
              </span>
            </span>
            <span className="ago">{ago(n.createdAt)}</span>
          </RowLink>
        ))
      )}
    </>
  );
}

// ───────────── search ─────────────

const TIPS: [string, string][] = [
  ["founder", "People who may be starting something"],
  ["left", "Left a role and haven't joined anywhere"],
  ["headline", "Changed their headline"],
  ["[swiggy zepto]", "Use [ ] to match either word"],
  ["notes", "People you've written a note about"],
  ["between", "Left their last role, nothing new listed"],
  ["alumni", "Elite-institute alumni (IIT, IIM, Oxford…)"],
  ["-accel", "Put - before a word to exclude it"],
];

export function searchModel(people: PersonRow[], q: string, sel?: string) {
  const results = q ? searchPeople(people, q) : [];
  return { results, sel: sel && results.some((p) => p.id === sel) ? sel : results[0]?.id };
}

export function SearchMain({ q, results, sel }: { q: string; results: PersonRow[]; sel?: string }) {
  return (
    <>
      <header className="hdr">
        <CollapseButton open />
        <h1>Search</h1>
        <SearchForm q={q} />
      </header>
      {!q ? (
        <div className="tips">
          <span className="cap">ⓘ Search tips</span>
          <div className="tipgrid">
            {TIPS.map(([k, d]) => (
              <Link key={k} className="tip" href={`/search?q=${encodeURIComponent(k)}`}>
                <code>{k}</code>
                <span>{d}</span>
              </Link>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div className="sec">
            <span className="cap">
              {results.length} {results.length === 1 ? "result" : "results"} for “{q}”
            </span>
            <Link className="tlink" href="/search">
              Clear
            </Link>
          </div>
          {results.length ? (
            results.map((p) => <PersonRowView key={p.id} p={p} selected={p.id === sel} previewHref={withSel("/search", { q }, p.id)} />)
          ) : (
            <div className="empty">
              <b>No matches</b>Try a company name, a city, or one of the search tips.
            </div>
          )}
        </>
      )}
    </>
  );
}

// ───────────── a group ─────────────

export interface GroupInfo {
  id: string;
  name: string;
  color: GroupColor;
  cadenceDays: number | null;
  members: number;
}

export interface GroupModel {
  id: string;
  group?: GroupInfo;
  others: { id: string; name: string }[];
  members: PersonRow[];
  list: PersonRow[];
  memberIds: Set<string>;
  view: "people" | "highlights";
  editing: boolean;
  sort: ReturnType<typeof parseSort>;
  sortParam?: string;
  editParam?: string;
  feed: FeedItem[];
  sel?: string;
}

// One group, like Mesh: its people (or, on Highlights, the feed for just them). Starred, Founder watch and Between
// roles are built in; anything else is one of the user's groups, or null when there's no such group.
export const BUILT_IN_GROUPS = ["starred", "founder", "between", "alumni"];
export function groupModel(x: {
  id: string;
  people: PersonRow[];
  groups: GroupInfo[];
  memberIds?: Set<string>; // the group's members, for the user's own groups
  feed: FeedItem[];
  view?: string;
  sel?: string;
  sort?: string;
  edit?: string;
}): GroupModel | null {
  const group = x.groups.find((g) => g.id === x.id);
  if (!BUILT_IN_GROUPS.includes(x.id) && !group) return null;
  const members =
    x.id === "starred"
      ? x.people.filter((p) => p.starred)
      : x.id === "founder"
        ? x.people.filter((p) => p.founder)
        : x.id === "between"
          ? x.people.filter((p) => p.between)
          : x.id === "alumni"
            ? x.people.filter((p) => p.alumni.length)
            : x.people.filter((p) => x.memberIds?.has(p.id));
  const view = x.view === "highlights" ? "highlights" : "people";
  const sort = parseSort(x.sort);
  // Between roles lists whoever left most recently first, unless another order is picked.
  const list =
    x.id === "between" && (!x.sort || x.sort === "left")
      ? [...members].sort((a, b) => (b.between?.end ?? "").localeCompare(a.between?.end ?? "") || a.name.localeCompare(b.name))
      : sortPeople(members, sort);
  const memberIds = new Set(members.map((m) => m.id));
  const feed = view === "highlights" ? x.feed.filter((i) => (i.kind === "signal" ? memberIds.has(i.person.id) : i.people.some((p) => memberIds.has(p.id)))) : [];
  return {
    id: x.id,
    group,
    others: x.groups.filter((g) => g.id !== x.id).map((g) => ({ id: g.id, name: g.name })),
    members,
    list,
    memberIds,
    view,
    editing: Boolean(group && (x.edit || members.length === 0)),
    sort,
    sortParam: x.sort,
    editParam: x.edit,
    feed,
    sel: x.sel && memberIds.has(x.sel) ? x.sel : view === "people" ? list[0]?.id : undefined,
  };
}

export function GroupMain({ m }: { m: GroupModel }) {
  const { id, group, members, list, memberIds, view, editing, sort, sel } = m;
  const base = `/groups/${id}`;
  const title =
    id === "starred" ? (
      <>{Icon.starFill(13)} Starred</>
    ) : id === "founder" ? (
      <>
        <span style={{ color: "var(--tag-fg)", display: "grid" }}>{Icon.flame(13)}</span> Founder watch
      </>
    ) : id === "between" ? (
      <>
        <span style={{ display: "grid" }}>{Icon.logout(13)}</span> Between roles
      </>
    ) : id === "alumni" ? (
      <>Elite alumni</>
    ) : null;
  return (
    <>
      <header className="hdr">
        <CollapseButton open />
        <div className="ptabs" role="tablist">
          {group && view === "people" ? (
            <span role="tab" aria-selected className="ptab gtab">
              <span className="gdot" style={{ background: GROUP_COLORS[group.color] }} />
              <GroupName id={group.id} name={group.name} autoEdit={Boolean(m.editParam) && group.name === "New Group"} />
            </span>
          ) : (
            <Link role="tab" href={base} aria-selected={view === "people"} className="ptab gtab">
              {group ? (
                <>
                  <span className="gdot" style={{ background: GROUP_COLORS[group.color] }} />
                  {group.name}
                </>
              ) : (
                title
              )}
            </Link>
          )}
          <Link role="tab" href={`${base}?view=highlights`} aria-selected={view === "highlights"} className="ptab">
            Highlights
          </Link>
        </div>
        <div className="hicons">
          {view === "people" && members.length > 0 &&
            (id === "between" ? (
              <SortMenu
                current={!m.sortParam || m.sortParam === "left" ? "left" : sort}
                options={[["left", "Left most recently"], ...SORTS]}
                hrefFor={Object.fromEntries([["left", base], ...SORTS.map(([k]) => [k, `${base}?sort=${k}`])])}
              />
            ) : (
              <SortMenu current={sort} options={SORTS} hrefFor={Object.fromEntries(SORTS.map(([k]) => [k, k === "last" ? base : `${base}?sort=${k}`]))} />
            ))}
          {group && <GroupAddPeople groupId={group.id} existing={[...memberIds]} />}
          {group && (
            <Link className="ib" href={editing ? base : `${base}?edit=1`} aria-pressed={editing} title={editing ? "Done" : "Group settings"} aria-label="Group settings">
              {editing ? Icon.done() : Icon.settings(17)}
            </Link>
          )}
        </div>
      </header>
      {view === "people" ? (
        <>
          <BulkBar groups={m.others} />
          {members.length > 0 && (
            <div className="sec">
              <span className="cap">
                {members.length.toLocaleString()} {members.length === 1 ? "person" : "people"}
              </span>
            </div>
          )}
          {members.length === 0 ? (
            group ? (
              <div className="gempty">
                {Icon.group(28)}
                <b>Add People</b>
                <span>
                  Add anyone to this group by tapping <GroupAddPeople groupId={group.id} existing={[]} big /> or typing <span className="kbd">A</span>
                </span>
              </div>
            ) : (
              <div className="empty">
                <b>No one here yet</b>
                {id === "starred"
                  ? "Use the star on any signal or person to add them here."
                  : id === "between"
                    ? "People whose every role on LinkedIn has ended, with nothing new listed (no new company, stealth or founder role), show up here once their full profile is fetched."
                    : id === "alumni"
                      ? "People whose LinkedIn headline names a top institute (IIT, IIM, BITS, NIT, ISB, Russell Group, top global business schools) show up here."
                      : "People who leave a role without joining somewhere, or whose headline mentions a new venture, show up here."}
              </div>
            )
          ) : (
            list.map((p) => (
              <PersonRowView
                key={p.id}
                p={p}
                selected={!editing && p.id === sel}
                previewHref={withSel(base, { sort: m.sortParam }, p.id)}
                extra={
                  group ? (
                    <GroupMemberRemove groupId={group.id} contactId={p.id} name={p.name} />
                  ) : id === "between" && p.between ? (
                    <span className="cap" title={p.between.role ?? undefined}>
                      Left {p.between.company}
                      {p.between.end ? ` · ${monthYear(p.between.end)}` : ""}
                      {p.between.onBreak ? " · on a career break" : ""}
                    </span>
                  ) : id === "alumni" && p.alumni.length ? (
                    <span className="cap" title={p.alumni.join(", ")}>
                      {p.alumni.slice(0, 2).join(" · ")}
                      {p.alumni.length > 2 ? ` +${p.alumni.length - 2}` : ""}
                    </span>
                  ) : undefined
                }
              />
            ))
          )}
        </>
      ) : (
        <FeedList items={m.feed} sel={sel} previewHref={(pid) => withSel(base, { view: "highlights" }, pid)} emptyText="Nothing new from the people in this group yet. Changes to their profiles show up here." />
      )}
      <div style={{ height: 40 }} aria-hidden />
    </>
  );
}

export function GroupSettings({ g }: { g: GroupInfo }) {
  return (
    <div className="pp">
      <section>
        <h4 className="cap">Color</h4>
        <GroupColors id={g.id} current={g.color} colors={GROUP_COLORS} />
      </section>
      <section>
        <h4 className="cap">Reconnect</h4>
        <p className="muted" style={{ fontSize: 13, marginBottom: 12 }}>
          How often to suggest reaching out to people in this group. Suggestions show on Home when someone is due.
        </p>
        <GroupCadence id={g.id} current={g.cadenceDays} options={CADENCES} />
        <p className="small muted" style={{ marginTop: 8 }}>
          {CADENCES.find((c) => c.days === g.cadenceDays)?.label ?? `Every ${g.cadenceDays} days`}
        </p>
      </section>
      <section>
        <GroupDelete id={g.id} name={g.name} />
      </section>
    </div>
  );
}
