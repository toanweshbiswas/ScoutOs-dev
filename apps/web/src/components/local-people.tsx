"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { PersonRowView, sortPeople, type PeopleSort } from "./people";
import { useLocalData } from "./local-data";
import { loadPeopleLocal, PEOPLE_TABLES, type LocalPeople } from "@/lib/local/people";
import { withSel } from "@/lib/urls";

// People in the Mac app: the list is built from the on-device copy (stage 2 of offline-first), not sent by the
// server, and rebuilds itself within a second of any change syncing in. Same rows, counts and links as the
// server version in app/people/page.tsx. While the copy finishes its first download it says so; if the copy
// can't be used, it offers the server's list (/people?source=server).
export function LocalPeopleList({
  sort,
  sortParam,
  limit: limitParam,
  sel,
  page,
  feedDays,
}: {
  sort: PeopleSort;
  sortParam?: string;
  limit?: string;
  sel?: string;
  page: number;
  feedDays: number;
}) {
  const local = useLocalData();
  const router = useRouter();
  const [data, setData] = useState<LocalPeople | null>(null);
  const ready = Boolean(local?.db) && Boolean(local?.hasCopy);

  useEffect(() => {
    if (!local?.db || !ready) return;
    const db = local.db;
    let alive = true;
    const load = () =>
      loadPeopleLocal(db, feedDays)
        .then((d) => alive && setData(d))
        .catch((e) => console.warn("[local people]", e instanceof Error ? e.message : e));
    void load();
    const stop = db.onChange({ onChange: () => void load() }, { tables: PEOPLE_TABLES, throttleMs: 800 });
    return () => {
      alive = false;
      stop();
    };
  }, [local?.db, ready, feedDays]);

  const list = data ? sortPeople(data.people, sort) : [];
  const selected = sel && list.some((p) => p.id === sel) ? sel : list[0]?.id;

  // With nothing chosen, open the first person's preview, as the server version does.
  useEffect(() => {
    if (data && !sel && list[0]) router.replace(withSel("/people", { sort: sortParam, limit: limitParam }, list[0].id), { scroll: false });
    // Only when the list first arrives or the selection is cleared.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(data), sel]);

  if (!data) {
    return (
      <div className="empty">
        {!local || local.status === "error" ? (
          <>
            <b>Couldn&apos;t open the copy on this Mac</b>
            <Link className="tlink blue" href={`/people?source=server${sortParam ? `&sort=${sortParam}` : ""}`}>
              Load the list from the server instead
            </Link>
          </>
        ) : (
          <>
            <b>Loading from this Mac…</b>
            {local?.progress != null ? `${Math.floor(local.progress * 100)}% of your network saved so far.` : "Your network is being saved to this Mac."}
          </>
        )}
      </div>
    );
  }

  const limit = Math.max(page, Math.min(list.length, Number(limitParam) || page));
  const shown = list.slice(0, limit);
  const more = new URLSearchParams({ ...(sortParam ? { sort: sortParam } : {}), limit: String(limit + page * 2) });
  return (
    <>
      <div className="sec">
        <span className="cap">
          {list.length.toLocaleString()} {list.length === 1 ? "person" : "people"}
        </span>
        {data.duplicates.length > 0 && (
          <Link className="tlink blue" href="/people?tab=duplicates">
            {data.duplicates.length} possible duplicates →
          </Link>
        )}
      </div>
      {list.length ? (
        <>
          {shown.map((p) => (
            <PersonRowView key={p.id} p={p} selected={p.id === selected} previewHref={withSel("/people", { sort: sortParam, limit: limitParam }, p.id)} />
          ))}
          {list.length > shown.length && (
            <div className="sec">
              <Link className="tlink blue" scroll={false} href={`/people?${more}`}>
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
    </>
  );
}
