import Link from "next/link";
import { redirect } from "next/navigation";
import { addContact } from "../actions";
import { CollapseButton } from "@/components/client";
import { BulkBar, DuplicateActions, SortMenu, WorldMap, type MapPoint } from "@/components/crm-client";
import { AddContactForm } from "@/components/forms";
import { PersonRowView, SORTS, parseSort, sortPeople } from "@/components/people";
import { Shell } from "@/components/shell";
import { LocalPeopleList } from "@/components/local-people";
import { LocalPersonPanel } from "@/components/local-person";
import { localPersonOpts, readsLocally } from "@/lib/mac-app";
import { settings } from "@/lib/settings";
import { PersonPanel } from "@/components/person-panel";
import { withSel } from "@/lib/urls";
import { Avatar, Icon, agoText } from "@/components/ui";
import { currentUser } from "@/lib/auth";
import { findDuplicates, loadArchived, loadGroups } from "@/lib/crm";
import { loadPeople, type PersonRow } from "@/lib/feed";
import { MAP_H, MAP_W, placeOf, project, worldLand } from "@/lib/geo";

type Tab = "all" | "duplicates" | "map" | "archive";
const TABS: [Tab, string][] = [
  ["all", "People"],
  ["duplicates", "Duplicates"],
  ["map", "Map"],
  ["archive", "Archive"],
];
const PAGE = 100;

export default async function People({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; add?: string; sel?: string; limit?: string; sort?: string; dup?: string; place?: string; source?: string }>;
}) {
  const sp = await searchParams;
  // Starred and Founder watch used to be tabs here; they're groups now.
  if (sp.tab === "starred" || sp.tab === "founder") redirect(`/groups/${sp.tab}`);
  const { userId } = await currentUser();
  const tab: Tab = (TABS.map(([k]) => k) as string[]).includes(sp.tab ?? "") ? (sp.tab as Tab) : "all";
  // In the Mac app the list is built from the on-device copy (components/local-people.tsx), so the server skips
  // the heaviest query; ?source=server is the way back if that copy can't be used.
  const localList = tab === "all" && (await readsLocally(sp.source));
  const [all, groups] = await Promise.all([localList ? Promise.resolve([] as PersonRow[]) : loadPeople(userId), loadGroups(userId)]);
  const dups = !localList && (tab === "duplicates" || tab === "all") ? await findDuplicates(userId, all) : [];
  const tabHref = (k: Tab) => (k === "all" ? "/people" : `/people?tab=${k}`);

  const header = (right?: React.ReactNode) => (
    <header className="hdr">
      <CollapseButton open />
      <div className="ptabs" role="tablist">
        {TABS.map(([k, l]) => (
          <Link key={k} role="tab" href={tabHref(k)} aria-selected={tab === k} className="ptab">
            {l}
          </Link>
        ))}
      </div>
      <div className="hicons">{right}</div>
    </header>
  );

  if (tab === "duplicates") {
    const set = dups.find((x) => x.key === sp.dup) ?? dups[0];
    return (
      <Shell section="people" panel={set ? <DuplicatePanel people={set.people} /> : undefined}>
        {header()}
        {dups.length > 0 && (
          <div className="progress">
            <span>{dups.length}</span>
          </div>
        )}
        {dups.length === 0 ? (
          <div className="empty">
            <b>No possible duplicates</b>
            People whose names look like the same person (“Rahul .” and “Rahul”, “Manu Kumar Jain” and “Manu Jain”) show up here to merge
            or keep apart.
          </div>
        ) : (
          dups.map((x) => (
            <Link key={x.key} href={`/people?tab=duplicates&dup=${encodeURIComponent(x.key)}`} scroll={false} className={`row dup${x.key === set?.key ? " sel" : ""}`}>
              <span className="pair">
                {x.people.slice(0, 2).map((p) => (
                  <Avatar key={p.id} name={p.name} avatarId={p.avatarId} size={26} />
                ))}
              </span>
              <span className="dup-names">{x.people.map((p) => p.name).join(", ")}</span>
              <DuplicateActions ids={x.people.map((p) => p.id)} primary={pickPrimary(x.people).id} compact />
            </Link>
          ))
        )}
      </Shell>
    );
  }

  if (tab === "map") {
    const byPlace = new Map<string, { label: string; lat: number; lon: number; people: PersonRow[] }>();
    let unplaced = 0;
    for (const p of all) {
      const pl = placeOf(p.location);
      if (!pl) {
        unplaced++;
        continue;
      }
      const cur = byPlace.get(pl.key) ?? { label: pl.label, lat: pl.lat, lon: pl.lon, people: [] };
      cur.people.push(p);
      byPlace.set(pl.key, cur);
    }
    const points: MapPoint[] = [...byPlace].map(([key, v]) => {
      const [x, y] = project(v.lat, v.lon);
      const withPhoto = [...v.people].sort((a, b) => Number(Boolean(b.avatarId)) - Number(Boolean(a.avatarId)));
      return { key, label: v.label, x, y, count: v.people.length, people: withPhoto.slice(0, 3).map(({ id, name, avatarId }) => ({ id, name, avatarId })) };
    });
    const here = sp.place ? byPlace.get(sp.place) : undefined;
    return (
      <Shell section="people" panel={here ? <PlacePanel label={here.label} people={here.people} /> : <MapHint places={byPlace.size} />}>
        {header()}
        <WorldMap land={worldLand()} points={points} w={MAP_W} h={MAP_H} selected={sp.place} unplaced={unplaced} />
      </Shell>
    );
  }

  if (tab === "archive") {
    const list = await loadArchived(userId);
    const sel = sp.sel && list.some((p) => p.id === sp.sel) ? sp.sel : list[0]?.id;
    return (
      <Shell section="people" panel={<PersonPanel id={sel} mode="preview" />}>
        {header()}
        <BulkBar groups={[]} archived />
        <div className="sec">
          <span className="cap">{list.length} archived</span>
        </div>
        {list.length === 0 ? (
          <div className="empty">
            <b>Nothing archived</b>
            Select people on the People tab and choose Archive to hide them everywhere without deleting them.
          </div>
        ) : (
          list.map((p) => (
            <PersonRowView
              key={p.id}
              selected={p.id === sel}
              previewHref={withSel("/people", { tab: "archive" }, p.id)}
              p={{ ...p, location: null, starred: false, founder: false, lastSignalAt: null, fetched: true, hasNotes: false, signalTypes: [], skills: [], strength: "low", createdAt: p.archivedAt, hay: "" }}
              extra={<span className="cap">{agoText(p.archivedAt)}</span>}
            />
          ))
        )}
      </Shell>
    );
  }

  const sort = parseSort(sp.sort);
  if (localList) {
    return (
      <Shell section="people" panel={<LocalPersonPanel id={sp.sel} mode="preview" opts={localPersonOpts()} />}>
        {header(
          <>
            <SortMenu current={sort} options={SORTS} hrefFor={Object.fromEntries(SORTS.map(([k]) => [k, k === "last" ? "/people" : `/people?sort=${k}`]))} />
            <Link className="ib" href="/people?add=1" title="Add a person (P)" aria-label="Add a person">
              {Icon.plus()}
            </Link>
          </>,
        )}
        <BulkBar groups={groups.map((g) => ({ id: g.id, name: g.name }))} />
        {sp.add && (
          <div className="addbar">
            <AddContactForm action={addContact} />
          </div>
        )}
        <LocalPeopleList sort={sort} sortParam={sp.sort} limit={sp.limit} sel={sp.sel} page={PAGE} feedDays={settings().FEED_DAYS} />
        <div style={{ height: 40 }} aria-hidden />
      </Shell>
    );
  }
  const list = sortPeople(all, sort);
  const limit = Math.max(PAGE, Math.min(list.length, Number(sp.limit) || PAGE));
  const shown = list.slice(0, limit);
  const sel = sp.sel && list.some((p) => p.id === sp.sel) ? sp.sel : list[0]?.id;
  const q = (extra: Record<string, string>) => {
    const u = new URLSearchParams({ ...(sp.sort ? { sort: sp.sort } : {}), ...extra });
    return `/people${u.size ? `?${u}` : ""}`;
  };
  return (
    <Shell section="people" panel={<PersonPanel id={sel} mode="preview" />}>
      {header(
        <>
          <SortMenu current={sort} options={SORTS} hrefFor={Object.fromEntries(SORTS.map(([k]) => [k, k === "last" ? "/people" : `/people?sort=${k}`]))} />
          <Link className="ib" href="/people?add=1" title="Add a person (P)" aria-label="Add a person">
            {Icon.plus()}
          </Link>
        </>,
      )}
      <BulkBar groups={groups.map((g) => ({ id: g.id, name: g.name }))} />
      {sp.add && (
        <div className="addbar">
          <AddContactForm action={addContact} />
        </div>
      )}
      <div className="sec">
        <span className="cap">{list.length.toLocaleString()} {list.length === 1 ? "person" : "people"}</span>
        {dups.length > 0 && (
          <Link className="tlink blue" href="/people?tab=duplicates">
            {dups.length} possible duplicates →
          </Link>
        )}
      </div>
      {list.length ? (
        <>
          {shown.map((p) => (
            <PersonRowView key={p.id} p={p} selected={p.id === sel} previewHref={withSel("/people", { sort: sp.sort, limit: sp.limit }, p.id)} />
          ))}
          {list.length > shown.length && (
            <div className="sec">
              <Link className="tlink blue" scroll={false} href={q({ limit: String(limit + PAGE * 2) })}>
                Show more · {list.length - shown.length} left
              </Link>
            </div>
          )}
        </>
      ) : (
        <div className="empty">
          <b>No one here yet</b>
          Your LinkedIn connections appear here once the Mac app or extension syncs them.
        </div>
      )}
      <div style={{ height: 40 }} aria-hidden />
    </Shell>
  );
}

// The person to keep when merging: the most complete profile (fetched, photo, skills, headline), then the
// cleaner name.
function pickPrimary(people: PersonRow[]): PersonRow {
  const score = (p: PersonRow) => (p.fetched ? 1000 : 0) + (p.avatarId ? 500 : 0) + p.skills.length * 10 + Math.min(p.headline?.length ?? 0, 100);
  const clean = (p: PersonRow) => p.name.replace(/[^\p{L}\s]/gu, "").trim().length - p.name.length; // 0 when nothing to strip
  return [...people].sort((a, b) => score(b) - score(a) || clean(b) - clean(a))[0];
}

function DuplicatePanel({ people }: { people: PersonRow[] }) {
  const primary = pickPrimary(people);
  return (
    <div className="pp">
      <section>
        <h4 className="cap">{people.length} potential duplicates</h4>
        <p className="muted" style={{ fontSize: 13 }}>
          These names look alike. Merge keeps <b style={{ color: "var(--fg)" }}>{primary.name}</b> and folds the others into it: sources, notes,
          reminders and groups all move over.
        </p>
      </section>
      {people.map((p) => (
        <Link key={p.id} href={`/people/${p.id}`} className={`dupcard${p.id === primary.id ? " keep" : ""}`}>
          <div className="dupcard-h">
            <Avatar name={p.name} avatarId={p.avatarId} size={32} />
            <b>{p.name}</b>
            {p.id === primary.id && <span className="tag blue">Keep</span>}
          </div>
          <div className="dupcard-b">
            <span className="cap">Sources</span>
            <span className="small">{p.headline ?? (p.fetched ? "LinkedIn" : "LinkedIn · profile not fetched yet")}</span>
            {p.location && <span className="small muted">{p.location}</span>}
          </div>
        </Link>
      ))}
      <DuplicateActions ids={people.map((p) => p.id)} primary={primary.id} />
    </div>
  );
}

function PlacePanel({ label, people }: { label: string; people: PersonRow[] }) {
  return (
    <div className="pp">
      <section>
        <h4 className="cap">{label}</h4>
        <p className="muted" style={{ fontSize: 13 }}>
          {people.length === 1 ? "1 person" : `${people.length.toLocaleString()} people`}
        </p>
      </section>
      <div className="plist">
        {people.slice(0, 200).map((p) => (
          <Link key={p.id} href={`/people/${p.id}`} style={{ display: "grid", gridTemplateColumns: "22px minmax(0,1fr)", gap: 10, alignItems: "center", padding: "6px 0" }}>
            <Avatar name={p.name} avatarId={p.avatarId} size={22} />
            <span style={{ minWidth: 0 }}>
              <b>{p.name}</b>
              <small>{p.location}</small>
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}

function MapHint({ places }: { places: number }) {
  return (
    <div className="pp">
      <section>
        <h4 className="cap">Map</h4>
        <p className="muted" style={{ fontSize: 13 }}>
          Your people in {places.toLocaleString()} places, from the location on their LinkedIn profile. Click a cluster to zoom in or list who&apos;s there.
        </p>
      </section>
    </div>
  );
}

export const dynamic = "force-dynamic";
