import Link from "next/link";
import { notFound } from "next/navigation";
import { CollapseButton } from "@/components/client";
import { BulkBar, GroupAddPeople, GroupCadence, GroupColors, GroupDelete, GroupMemberRemove, GroupName, SortMenu } from "@/components/crm-client";
import { FeedList } from "@/components/feed-list";
import { PersonRowView, SORTS, parseSort, sortPeople } from "@/components/people";
import { PersonPanel } from "@/components/person-panel";
import { Shell } from "@/components/shell";
import { Icon } from "@/components/ui";
import { currentUser } from "@/lib/auth";
import { CADENCES, GROUP_COLORS, groupMemberIds, loadGroups, type Group } from "@/lib/crm";
import { loadFeed, loadPeople, type PersonRow } from "@/lib/feed";
import { withSel } from "@/lib/urls";

// One group, like Mesh: its people (or, on Highlights, the feed for just them) with the selected person on
// the right. Your own groups also get a name you can edit, a color and a reconnect rhythm.
export default async function GroupPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ view?: string; sel?: string; sort?: string; edit?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { userId } = await currentUser();
  const [all, groups] = await Promise.all([loadPeople(userId), loadGroups(userId)]);

  let group: Group | undefined;
  let members: PersonRow[];
  let title: React.ReactNode;
  if (id === "starred") {
    members = all.filter((p) => p.starred);
    title = <>{Icon.starFill(13)} Starred</>;
  } else if (id === "founder") {
    members = all.filter((p) => p.founder);
    title = <><span style={{ color: "var(--tag-fg)", display: "grid" }}>{Icon.flame(13)}</span> Founder watch</>;
  } else {
    group = groups.find((g) => g.id === id);
    if (!group) notFound();
    const ids = await groupMemberIds(userId, id);
    members = all.filter((p) => ids.has(p.id));
    title = null;
  }

  const view = sp.view === "highlights" ? "highlights" : "people";
  const base = `/groups/${id}`;
  const editing = Boolean(group && (sp.edit || members.length === 0));
  const sort = parseSort(sp.sort);
  const list = sortPeople(members, sort);
  const memberIds = new Set(members.map((m) => m.id));
  const feed = view === "highlights" ? (await loadFeed(userId)).filter((i) => (i.kind === "signal" ? memberIds.has(i.person.id) : i.people.some((p) => memberIds.has(p.id)))) : [];
  const sel = sp.sel && memberIds.has(sp.sel) ? sp.sel : view === "people" ? list[0]?.id : undefined;

  const panel = editing && group ? <GroupSettings g={group} /> : <PersonPanel id={sel} mode="preview" />;
  return (
    <Shell section="group" group={id} panel={panel}>
      <header className="hdr">
        <CollapseButton open />
        <div className="ptabs" role="tablist">
          {group && view === "people" ? (
            <span role="tab" aria-selected className="ptab gtab">
              <span className="gdot" style={{ background: GROUP_COLORS[group.color] }} />
              <GroupName id={group.id} name={group.name} autoEdit={Boolean(sp.edit) && group.name === "New Group"} />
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
          {view === "people" && members.length > 0 && (
            <SortMenu current={sort} options={SORTS} hrefFor={Object.fromEntries(SORTS.map(([k]) => [k, k === "last" ? base : `${base}?sort=${k}`]))} />
          )}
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
          <BulkBar groups={groups.filter((g) => g.id !== id).map((g) => ({ id: g.id, name: g.name }))} />
          {members.length > 0 && (
            <div className="sec">
              <span className="cap">{members.length.toLocaleString()} {members.length === 1 ? "person" : "people"}</span>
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
                  : "People who leave a role without joining somewhere, or whose headline mentions a new venture, show up here."}
              </div>
            )
          ) : (
            list.map((p) => (
              <PersonRowView
                key={p.id}
                p={p}
                selected={!editing && p.id === sel}
                previewHref={withSel(base, { sort: sp.sort }, p.id)}
                extra={group ? <GroupMemberRemove groupId={group.id} contactId={p.id} name={p.name} /> : undefined}
              />
            ))
          )}
        </>
      ) : (
        <FeedList items={feed} sel={sel} previewHref={(pid) => withSel(base, { view: "highlights" }, pid)} emptyText="Nothing new from the people in this group yet. Changes to their profiles show up here." />
      )}
      <div style={{ height: 40 }} aria-hidden />
    </Shell>
  );
}

function GroupSettings({ g }: { g: Group }) {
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
        <p className="small muted" style={{ marginTop: 8 }}>{CADENCES.find((c) => c.days === g.cadenceDays)?.label ?? `Every ${g.cadenceDays} days`}</p>
      </section>
      <section>
        <GroupDelete id={g.id} name={g.name} />
      </section>
    </div>
  );
}

export const dynamic = "force-dynamic";
