"use client";

import Link, { useRouter } from "./nav";
import { useEffect } from "react";
import { useLocal, useLocalFailed } from "./mac/use-local";
import { onDevice, useLocalData } from "./local-data";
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
  const failed = useLocalFailed();
  const data = useLocal(id ? `person:${id}:${JSON.stringify(opts)}` : null, (db) => loadPersonLocal(db, id!, opts), PERSON_TABLES);
  return { data: data ?? null, failed };
}

export function LocalPersonPanel({ id, mode, opts }: { id: string | null | undefined; mode: "preview" | "side"; opts: PersonOpts }) {
  const { data } = useLocalPerson(id, opts);
  if (!id) return <EmptyPanel />;
  if (!data) return <div className="pp-empty">Loading…</div>;
  return <PersonPanelView p={data.p} mode={mode} />;
}

export function LocalPersonMain({ id, tab, compose, remind, opts }: { id: string; tab: "timeline" | "about"; compose?: boolean; remind?: boolean; opts: PersonOpts }) {
  const { data, failed } = useLocalPerson(id, opts);
  const local = useLocalData();
  const router = useRouter();
  const merged = data?.p?.mergedInto;
  // Merged into someone else (Duplicates): their page is the one to show, as on the server.
  useEffect(() => {
    if (merged) router.replace(`/people/${merged}`);
  }, [merged, router]);

  if (!data) {
    return failed ? (
      <div className="empty">
        <b>Couldn&apos;t open the copy {onDevice(local)}</b>
        <Link className="tlink blue" href={`/people/${id}?source=server`}>
          Load this profile from the server instead
        </Link>
      </div>
    ) : (
      <div className="empty">
        <b>Loading the copy {onDevice(local)}…</b>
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
