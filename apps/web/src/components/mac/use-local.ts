"use client";

import type { PowerSyncDatabase } from "@powersync/web";
import { useEffect, useState } from "react";
import { useLocalData } from "../local-data";

// Reads one thing from the Mac app's on-device copy and keeps it current: it reloads whenever any of `tables`
// changes (a sync, or an edit made on this Mac). The last result for each key is kept for the session, so
// coming back to a screen draws it at once and then refreshes. `key` names what's loaded and with which
// inputs; null loads nothing.
const results = new Map<string, unknown>();

export function useLocal<T>(key: string | null, load: (db: PowerSyncDatabase) => Promise<T>, tables: string[], throttleMs = 500): T | undefined {
  const local = useLocalData();
  const db = local?.db ?? null;
  const ready = Boolean(db) && Boolean(local?.hasCopy);
  const [value, setValue] = useState<{ key: string | null; v: T | undefined }>(() => ({ key, v: key ? (results.get(key) as T | undefined) : undefined }));

  useEffect(() => {
    if (!key || !db || !ready) return;
    let alive = true;
    const run = () =>
      load(db)
        .then((v) => {
          results.set(key, v);
          if (alive) setValue({ key, v });
        })
        .catch((e) => console.warn(`[local ${key.split(":")[0]}]`, e instanceof Error ? e.message : e));
    void run();
    const stop = db.onChange({ onChange: () => void run() }, { tables, throttleMs });
    return () => {
      alive = false;
      stop();
    };
    // `key` stands for `load`'s inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, db, ready]);

  if (!key) return undefined;
  return value.key === key ? value.v : (results.get(key) as T | undefined);
}

// Whether the copy can't be used (so screens offer the server's version instead).
export function useLocalFailed(): boolean {
  const local = useLocalData();
  return !local || local.status === "error";
}
