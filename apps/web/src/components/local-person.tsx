"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useLocalData } from "./local-data";
import { EmptyPanel, PersonMain, PersonPanelView } from "./person-view";
import { loadPersonLocal, PERSON_TABLES, type LocalPerson } from "@/lib/local/person";
import type { RecheckRules } from "@/lib/person-model";

// A person's page and panel in the Mac app, drawn from the on-device copy (offline-first stage 2) with the same
// components the server uses (person-view.tsx), and redrawn within a second or two of any change syncing in.

export interface PersonOpts {
  feedDays: number;
  recheck: RecheckRules;
}

function useLocalPerson(id: string | null | undefined, opts: PersonOpts): { data: LocalPerson | null; failed: boolean } {
  const local = useLocalData();
  const [data, setData] = useState<LocalPerson | null>(null);
  const ready = Boolean(local?.db) && Boolean(local?.hasCopy);
  const key = JSON.stringify(opts);
  useEffect(() => {
    setData(null);
    if (!id || !local?.db || !ready) return;
    const db = local.db;
    let alive = true;
    const load = () =>
      loadPersonLocal(db, id, opts)
        .then((d) => alive && setData(d))
        .catch((e) => console.warn("[local person]", e instanceof Error ? e.message : e));
    void load();
    const stop = db.onChange({ onChange: () => void load() }, { tables: PERSON_TABLES, throttleMs: 500 });
    return () => {
      alive = false;
      stop();
    };
    // opts is compared by value (key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, local?.db, ready, key]);
  return { data, failed: !local || local.status === "error" };
}

export function LocalPersonPanel({ id, mode, opts }: { id: string | null | undefined; mode: "preview" | "side"; opts: PersonOpts }) {
  const { data } = useLocalPerson(id, opts);
  if (!id) return <EmptyPanel />;
  if (!data) return <div className="pp-empty">Loading…</div>;
  return <PersonPanelView p={data.p} mode={mode} />;
}

export function LocalPersonMain({ id, tab, compose, remind, opts }: { id: string; tab: "timeline" | "about"; compose?: boolean; remind?: boolean; opts: PersonOpts }) {
  const { data, failed } = useLocalPerson(id, opts);
  const router = useRouter();
  const merged = data?.p?.mergedInto;
  // Merged into someone else (Duplicates): their page is the one to show, as on the server.
  useEffect(() => {
    if (merged) router.replace(`/people/${merged}`);
  }, [merged, router]);

  if (!data) {
    return failed ? (
      <div className="empty">
        <b>Couldn&apos;t open the copy on this Mac</b>
        <Link className="tlink blue" href={`/people/${id}?source=server`}>
          Load this profile from the server instead
        </Link>
      </div>
    ) : (
      <div className="empty">
        <b>Loading from this Mac…</b>
      </div>
    );
  }
  if (!data.p) {
    return (
      <div className="empty">
        <b>This person isn&apos;t here</b>
        They may have been deleted, or this link is from another account.
      </div>
    );
  }
  return <PersonMain p={data.p} ahead={data.ahead} tab={tab} compose={compose} remind={remind} />;
}
