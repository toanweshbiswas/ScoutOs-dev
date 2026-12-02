"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect } from "react";
import { addContact, openedPerson } from "@/app/actions";
import { CollapseButton } from "../client";
import { BulkBar, SortMenu } from "../crm-client";
import { AddContactForm } from "../forms";
import { HomeMain, ReconnectPanel, homeModel } from "../home-view";
import { GroupMain, GroupSettings, NotesMain, SearchMain, groupModel, notesSel, searchModel } from "../lists-view";
import { LocalPeopleList, useLocalPeople } from "../local-people";
import { LocalPersonMain, LocalPersonPanel } from "../local-person";
import Link, { MacNavProvider, useRouter } from "../nav";
import { SORTS, parseSort } from "../people";
import { ShellView, type Section, type ShellData } from "../shell-view";
import { Icon } from "../ui";
import { useLocal, useLocalFailed } from "./use-local";
import { setLocalWriter } from "../edits";
import { onDevice, useLocalData } from "../local-data";
import {
  HOME_TABLES,
  SHELL_TABLES,
  loadFeedLocal,
  loadGroupMembersLocal,
  loadNotesLocal,
  loadReconnectsLocal,
  loadRunLocal,
  loadShellLocal,
  type LocalShell,
  type MacOpts,
} from "@/lib/local/home";
import type { FeedItem } from "@/lib/feed-model";
import { dayKey } from "@/lib/zone";

// The Mac app's single page: Home, People, a person, Notes, groups and Search, all drawn from the on-device copy
// with the same components the server's pages use. The address decides the screen; links between these screens
// change it in place (components/nav.tsx), so nothing waits on the server and it all works offline. The proxy
// (src/proxy.ts) sends these addresses here; any other page is the server's.

const PAGE = 100;

export function MacScreens({ opts }: { opts: MacOpts }) {
  return (
    <MacNavProvider>
      <Suspense>
        <Screens opts={opts} />
      </Suspense>
    </MacNavProvider>
  );
}

type Frame = { feed: FeedItem[]; shell: LocalShell };
type Params = URLSearchParams;
interface Screen {
  section: Section;
  group?: string;
  main: React.ReactNode;
  panel?: React.ReactNode;
}

function Screens({ opts }: { opts: MacOpts }) {
  // Lets the app open with no internet (public/sw.js).
  useEffect(() => {
    navigator.serviceWorker?.register("/sw.js").catch((e) => console.warn("[offline] couldn't set up:", e instanceof Error ? e.message : e));
  }, []);
  // Edits on these screens are saved to the on-device copy first (components/edits.ts).
  const local = useLocalData();
  const router = useRouter();
  useEffect(() => {
    if (!local?.db) return;
    setLocalWriter({ db: local.db, userId: local.userId, feedDays: opts.feedDays, navigate: (href) => router.push(href) });
    return () => setLocalWriter(null);
  }, [local?.db, local?.userId, opts.feedDays, router]);
  const path = usePathname();
  const sp = useSearchParams();
  const frame = useLocal<Frame>(
    `frame:${opts.feedDays}:${opts.newConnectionDays}:${opts.unlinkedState}`,
    async (db) => {
      const feed = await loadFeedLocal(db, opts);
      return { feed, shell: await loadShellLocal(db, opts, feed) };
    },
    SHELL_TABLES,
  );
  const data: ShellData = {
    email: opts.email,
    admin: opts.admin,
    ...(frame?.shell ?? {
      counts: { people: 0, starred: 0, founders: 0, between: 0, alumni: 0 },
      feedOpen: 0,
      notes: 0,
      groups: [],
      prefs: { showNotes: true, showFounderWatch: true },
      linkedin: { ...opts.linkedin, state: opts.linkedin.handle ? "connected" : opts.unlinkedState },
      activity: [],
    }),
  };
  // Load the people list and notes in the background from the start, so the first visit to People, Search, a
  // group or Notes is as quick as the rest.
  useLocalPeople(opts.feedDays);
  useNotes();
  const s = screen(path, sp, opts, frame);
  return (
    <ShellView section={s.section} group={s.group} panel={s.panel} data={data}>
      {s.main}
    </ShellView>
  );
}

function screen(path: string, sp: Params, opts: MacOpts, frame: Frame | undefined): Screen {
  const person = /^\/people\/([0-9a-f-]{36})$/.exec(path)?.[1];
  const group = /^\/groups\/([^/]+)$/.exec(path)?.[1];
  if (path === "/") return { section: "home", main: <HomeScreen opts={opts} frame={frame} sp={sp} />, panel: <HomePanel opts={opts} frame={frame} sp={sp} /> };
  if (path === "/people") return { section: "people", main: <PeopleScreen opts={opts} frame={frame} sp={sp} />, panel: <LocalPersonPanel id={sp.get("sel")} mode="preview" opts={opts} /> };
  if (person) return { section: "people", main: <PersonScreen id={person} sp={sp} opts={opts} />, panel: <LocalPersonPanel id={person} mode="side" opts={opts} /> };
  if (path === "/notes") return { section: "notes", main: <NotesScreen sp={sp} />, panel: <NotesPanel sp={sp} opts={opts} /> };
  if (path === "/search") return { section: "search", main: <SearchScreen sp={sp} opts={opts} />, panel: sp.get("q") ? <SearchPanel sp={sp} opts={opts} /> : undefined };
  if (group) return { section: "group", group, main: <GroupScreen id={group} sp={sp} opts={opts} frame={frame} />, panel: <GroupPanel id={group} sp={sp} opts={opts} frame={frame} /> };
  return { section: "home", main: <Waiting /> };
}

// ───────────── while the copy loads, or if it can't be used ─────────────

function Waiting() {
  const local = useLocalData();
  const failed = useLocalFailed();
  if (failed) {
    const here = typeof location === "undefined" ? "/" : `${location.pathname}${location.search}`;
    return (
      <div className="empty">
        <b>Couldn&apos;t open the copy {onDevice(local)}</b>
        <a className="tlink blue" href={`${here}${here.includes("?") ? "&" : "?"}source=server`}>
          Load this page from the server instead
        </a>
      </div>
    );
  }
  return (
    <div className="empty">
      <b>Loading the copy {onDevice(local)}…</b>
      {local?.progress != null ? `${Math.floor(local.progress * 100)}% of your network saved so far.` : null}
    </div>
  );
}

// ───────────── Home ─────────────

function useHome(opts: MacOpts, frame: Frame | undefined, sp: Params) {
  const rec = useLocal("reconnects", loadReconnectsLocal, HOME_TABLES);
  const run = useLocal(`run:${opts.defaultCap}:${opts.maxCap}:${opts.pace}`, (db) => loadRunLocal(db, opts), ["linkedin_accounts", "refresh_jobs"]);
  if (!frame || !rec || !run) return null;
  return homeModel({ all: frame.feed, due: rec.due, doneKeys: rec.doneKeys, today: dayKey(run.timeZone), run, filter: sp.get("filter") ?? undefined, sel: sp.get("sel") ?? undefined });
}

function HomeScreen({ opts, frame, sp }: { opts: MacOpts; frame: Frame | undefined; sp: Params }) {
  const m = useHome(opts, frame, sp);
  return m ? <HomeMain m={m} /> : <Waiting />;
}

function HomePanel({ opts, frame, sp }: { opts: MacOpts; frame: Frame | undefined; sp: Params }) {
  const m = useHome(opts, frame, sp);
  if (!m) return <div className="pp-empty" />;
  return m.selReconnect ? <ReconnectPanel item={m.selReconnect} /> : <LocalPersonPanel id={m.sel} mode="preview" opts={opts} />;
}

// ───────────── People ─────────────

const PEOPLE_TABS: [string, string][] = [
  ["all", "People"],
  ["duplicates", "Duplicates"],
  ["map", "Map"],
  ["archive", "Archive"],
];

function PeopleScreen({ opts, frame, sp }: { opts: MacOpts; frame: Frame | undefined; sp: Params }) {
  const router = useRouter();
  const tab = sp.get("tab");
  // Starred and Founder watch used to be tabs here; they're groups now.
  useEffect(() => {
    if (tab === "starred" || tab === "founder") router.replace(`/groups/${tab}`);
  }, [tab, router]);
  const sortParam = sp.get("sort") ?? undefined;
  const sort = parseSort(sortParam);
  return (
    <>
      <header className="hdr">
        <CollapseButton open />
        <div className="ptabs" role="tablist">
          {PEOPLE_TABS.map(([k, l]) => (
            // The other tabs are the server's pages; don't make it build them unless they're opened.
            <Link key={k} role="tab" href={k === "all" ? "/people" : `/people?tab=${k}`} aria-selected={k === "all"} className="ptab" prefetch={false}>
              {l}
            </Link>
          ))}
        </div>
        <div className="hicons">
          <SortMenu current={sort} options={SORTS} hrefFor={Object.fromEntries(SORTS.map(([k]) => [k, k === "last" ? "/people" : `/people?sort=${k}`]))} />
          <Link className="ib" href="/people?add=1" title="Add a person (P)" aria-label="Add a person">
            {Icon.plus()}
          </Link>
        </div>
      </header>
      <BulkBar groups={(frame?.shell.groups ?? []).map((g) => ({ id: g.id, name: g.name }))} />
      {sp.get("add") && (
        <div className="addbar">
          <AddContactForm action={addContact} />
        </div>
      )}
      <LocalPeopleList sort={sort} sortParam={sortParam} limit={sp.get("limit") ?? undefined} sel={sp.get("sel") ?? undefined} page={PAGE} feedDays={opts.feedDays} />
      <div style={{ height: 40 }} aria-hidden />
    </>
  );
}

// ───────────── a person ─────────────

function PersonScreen({ id, sp, opts }: { id: string; sp: Params; opts: MacOpts }) {
  // Opening someone whose full profile hasn't been fetched moves them to the front of the queue (when online).
  useEffect(() => {
    openedPerson(id).catch(() => {});
  }, [id]);
  return <LocalPersonMain id={id} tab={sp.get("tab") === "about" ? "about" : "timeline"} compose={Boolean(sp.get("compose"))} remind={Boolean(sp.get("remind"))} opts={opts} />;
}

// ───────────── Notes ─────────────

const useNotes = () => useLocal("notes", loadNotesLocal, ["contact_notes", "contact_profiles"]);

function NotesScreen({ sp }: { sp: Params }) {
  const notes = useNotes();
  if (!notes) return <Waiting />;
  return <NotesMain notes={notes} sel={notesSel(notes, sp.get("sel") ?? undefined)?.id} />;
}

function NotesPanel({ sp, opts }: { sp: Params; opts: MacOpts }) {
  const notes = useNotes();
  const selected = notes ? notesSel(notes, sp.get("sel") ?? undefined) : undefined;
  return selected ? <LocalPersonPanel id={selected.person.id} mode="preview" opts={opts} /> : <div className="pp-empty" />;
}

// ───────────── Search ─────────────

function useSearch(sp: Params, opts: MacOpts) {
  const people = useLocalPeople(opts.feedDays);
  const q = (sp.get("q") ?? "").trim();
  return { q, people, ...searchModel(people?.people ?? [], q, sp.get("sel") ?? undefined) };
}

function SearchScreen({ sp, opts }: { sp: Params; opts: MacOpts }) {
  const s = useSearch(sp, opts);
  if (s.q && !s.people) return <Waiting />;
  return <SearchMain q={s.q} results={s.results} sel={s.sel} />;
}

function SearchPanel({ sp, opts }: { sp: Params; opts: MacOpts }) {
  const s = useSearch(sp, opts);
  return <LocalPersonPanel id={s.sel} mode="preview" opts={opts} />;
}

// ───────────── a group ─────────────

function useGroup(id: string, sp: Params, opts: MacOpts, frame: Frame | undefined) {
  const people = useLocalPeople(opts.feedDays);
  const own = Boolean(frame?.shell.groups.some((g) => g.id === id));
  const members = useLocal(own ? `members:${id}` : null, (db) => loadGroupMembersLocal(db, id), ["contact_group_members"]);
  if (!frame || !people || (own && !members)) return undefined;
  const get = (k: string) => sp.get(k) ?? undefined;
  return groupModel({ id, people: people.people, groups: frame.shell.groups, memberIds: members, feed: frame.feed, view: get("view"), sel: get("sel"), sort: get("sort"), edit: get("edit") });
}

function GroupScreen({ id, sp, opts, frame }: { id: string; sp: Params; opts: MacOpts; frame: Frame | undefined }) {
  const m = useGroup(id, sp, opts, frame);
  if (m === undefined) return <Waiting />;
  if (m === null) {
    return (
      <div className="empty">
        <b>This group isn&apos;t here</b>
        It may have been deleted.
      </div>
    );
  }
  return <GroupMain m={m} />;
}

function GroupPanel({ id, sp, opts, frame }: { id: string; sp: Params; opts: MacOpts; frame: Frame | undefined }) {
  const m = useGroup(id, sp, opts, frame);
  if (!m) return <div className="pp-empty" />;
  return m.editing && m.group ? <GroupSettings g={m.group} /> : <LocalPersonPanel id={m.sel} mode="preview" opts={opts} />;
}
