import Link from "next/link";
import { dayKey } from "@/lib/time";
import { CollapseButton, FilterMenu, MarkAllDone } from "@/components/client";
import { FeedList, itemPerson, type ListItem, type ReconnectItem } from "@/components/feed-list";
import { RunStrip, Shell } from "@/components/shell";
import { PersonPanel } from "@/components/person-panel";
import { withSel } from "@/lib/urls";
import { AutoRefresh } from "@/components/forms";
import { Avatar } from "@/components/ui";
import { currentUser } from "@/lib/auth";
import { loadReconnects } from "@/lib/crm";
import { db } from "@/lib/db";
import { FEED_FILTERS, feedCounts, filterFeed, loadFeed, loadRunPanel, type FeedFilter } from "@/lib/feed";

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

export default async function Home({ searchParams }: { searchParams: Promise<{ filter?: string; sel?: string }> }) {
  const { userId } = await currentUser();
  const sp = await searchParams;
  const filter = sp.filter === "reconnect" ? "reconnect" : (FEED_FILTERS as string[]).includes(sp.filter ?? "") ? (sp.filter as FeedFilter) : "all";
  const [all, run, due] = await Promise.all([loadFeed(userId), loadRunPanel(userId), loadReconnects(userId)]);

  // Due reconnects, three to a card like Mesh's "Reflect on your relationship with…". A card is done
  // once marked; their rhythm restarts then, so they drop off.
  const today = dayKey(run.timeZone);
  const doneKeys = due.length
    ? new Set((await (await db()).query<{ key: string }>("select key from feed_item_state where user_id = $1 and key like 'r:%'", [userId])).map((r) => r.key))
    : new Set<string>();
  const reconnects: ReconnectItem[] = [];
  for (let i = 0; i < due.length; i += 3) {
    const people = due.slice(i, i + 3);
    const key = `r:${today}:${people.map((p) => p.id.slice(0, 8)).join("-")}`;
    reconnects.push({ key, kind: "reconnect", at: new Date(Date.now() - i * 60_000), done: doneKeys.has(key), people });
  }

  const feed: ListItem[] = filter === "reconnect" ? reconnects : filter === "all" ? [...reconnects, ...all].sort((a, b) => b.at.getTime() - a.at.getTime()) : filterFeed(all, filter);
  const counts = { ...feedCounts(all), reconnect: reconnects.length };
  const open = feed.filter((i) => !i.done);
  const busy = run.syncing || (run.queued > 0 && !run.userPaused && !run.pausedUntil);
  const sel = sp.sel && feed.some((i) => itemPerson(i) === sp.sel) ? sp.sel : feed[0] ? itemPerson(feed[0]) : undefined;
  const selReconnect = reconnects.find((r) => r.key === sel);

  return (
    <Shell section="home" panel={selReconnect ? <ReconnectPanel item={selReconnect} /> : <PersonPanel id={sel} mode="preview" />}>
      <AutoRefresh active={busy} everyMs={15000} />
      <header className="hdr">
        <CollapseButton open />
        <h1>Home</h1>
        {filter !== "all" && <span className="cap sub">{FILTER_LABEL[filter]}</span>}
        <div className="hicons">
          <MarkAllDone keys={open.filter((i) => i.kind !== "reconnect").map((i) => i.key)} />
          <FilterMenu current={filter} options={[...FEED_FILTERS, "reconnect" as const].map((k) => ({ key: k, label: FILTER_LABEL[k], count: counts[k] }))} />
        </div>
      </header>
      <div className="progress">
        <span title="Items still open">{open.length}</span>
      </div>
      <RunStrip />
      <FeedList
        items={feed}
        sel={sel}
        previewHref={(id) => withSel("/", { filter: sp.filter }, id)}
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
    </Shell>
  );
}

function ReconnectPanel({ item }: { item: ReconnectItem }) {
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

export const dynamic = "force-dynamic";
