import Link from "./nav";
import { CollapseButton, FilterMenu, MarkAllDone } from "./client";
import { FeedList, itemPerson, type ListItem } from "./feed-list";
import { AutoRefresh } from "./forms";
import { Avatar } from "./ui";
import { FEED_FILTERS, feedCounts, filterFeed, reconnectCards, runStatus, type FeedFilter, type FeedItem, type ReconnectDue, type ReconnectItem, type RunStatusInput } from "@/lib/feed-model";
import { withSel } from "@/lib/urls";

// Home, drawn the same way from the server's data (app/page.tsx) and from the Mac app's on-device copy
// (components/mac/screens.tsx). No database or server-only code here.

const FILTER_LABEL: Record<FeedFilter | "reconnect", string> = {
  all: "All",
  headline: "Headline changes",
  job: "Job changes",
  left: "Left · not joined",
  promo: "Promotions",
  new: "New connections",
  founder: "Founder signals",
  reconnect: "Reconnect",
};

export interface HomeModel {
  filter: FeedFilter | "reconnect";
  filterParam?: string;
  feed: ListItem[];
  counts: Record<FeedFilter | "reconnect", number>;
  open: ListItem[];
  busy: boolean;
  sel?: string;
  selReconnect?: ReconnectItem;
  run: RunStatusInput;
}

// Due reconnects go three to a card like Mesh's "Reflect on your relationship with…"; `today` is the user's day
// (YYYY-MM-DD) and `doneKeys` the cards already marked.
export function homeModel(x: { all: FeedItem[]; due: ReconnectDue[]; doneKeys: Set<string>; today: string; run: RunStatusInput; filter?: string; sel?: string }): HomeModel {
  const filter = x.filter === "reconnect" ? "reconnect" : (FEED_FILTERS as string[]).includes(x.filter ?? "") ? (x.filter as FeedFilter) : "all";
  const reconnects = reconnectCards(x.due, x.today, x.doneKeys);
  const feed: ListItem[] =
    filter === "reconnect" ? reconnects : filter === "all" ? [...reconnects, ...x.all].sort((a, b) => b.at.getTime() - a.at.getTime()) : filterFeed(x.all, filter);
  const sel = x.sel && feed.some((i) => itemPerson(i) === x.sel) ? x.sel : feed[0] ? itemPerson(feed[0]) : undefined;
  return {
    filter,
    filterParam: x.filter,
    feed,
    counts: { ...feedCounts(x.all), reconnect: reconnects.length },
    open: feed.filter((i) => !i.done),
    busy: x.run.syncing || (x.run.queued > 0 && !x.run.userPaused && !x.run.pausedUntil),
    sel,
    selReconnect: reconnects.find((r) => r.key === sel),
    run: x.run,
  };
}

export function HomeMain({ m }: { m: HomeModel }) {
  const { filter, feed, run } = m;
  return (
    <>
      <AutoRefresh active={m.busy} everyMs={15000} />
      <header className="hdr">
        <CollapseButton open />
        <h1>Home</h1>
        {filter !== "all" && <span className="cap sub">{FILTER_LABEL[filter]}</span>}
        <div className="hicons">
          <MarkAllDone keys={m.open.filter((i) => i.kind !== "reconnect").map((i) => i.key)} />
          <FilterMenu current={filter} options={[...FEED_FILTERS, "reconnect" as const].map((k) => ({ key: k, label: FILTER_LABEL[k], count: m.counts[k] }))} />
        </div>
      </header>
      <div className="progress">
        <span title="Items still open">{m.open.length}</span>
      </div>
      <RunStripView run={run} />
      <FeedList
        items={feed}
        sel={m.sel}
        previewHref={(id) => withSel("/", { filter: m.filterParam }, id)}
        emptyText={
          filter === "all"
            ? "Changes show up here as profiles are re-checked: new jobs, people leaving a role, promotions and headline changes, plus anyone who joined your network in the last two weeks."
            : `No ${FILTER_LABEL[filter].toLowerCase()} right now.`
        }
        sectionLink={
          run.queued > 0 ? (
            <Link className="tlink blue" href="/runs">
              {run.queued.toLocaleString()} profiles waiting ↑
            </Link>
          ) : undefined
        }
      />
      {feed.length > 0 && <div style={{ height: 40 }} aria-hidden />}
    </>
  );
}

export function ReconnectPanel({ item }: { item: ReconnectItem }) {
  return (
    <div className="pp">
      <section>
        <div className="pp-name" style={{ fontSize: 18 }}>Reconnect</div>
        <span className="cap">Strengthen your relationships by staying in touch</span>
      </section>
      <section>
        <h4 className="cap">{item.people.length} reconnect {item.people.length === 1 ? "recommendation" : "recommendations"}</h4>
        <div className="plist">
          {item.people.map((p) => (
            <Link key={p.id} href={`/people/${p.id}`} style={{ display: "grid", gridTemplateColumns: "28px minmax(0,1fr)", gap: 12, alignItems: "center", padding: "7px 0" }}>
              <Avatar name={p.name} avatarId={p.avatarId} size={28} />
              <span style={{ minWidth: 0 }}>
                <b>{p.name}</b>
                <small>every {p.everyDays === 7 ? "week" : p.everyDays === 30 ? "month" : p.everyDays === 90 ? "quarter" : p.everyDays === 365 ? "year" : `${p.everyDays} days`}</small>
              </span>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}

export function RunStripView({ run }: { run: RunStatusInput }) {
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
