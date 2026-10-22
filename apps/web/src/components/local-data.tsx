"use client";

import { createContext, useContext, useEffect, useState } from "react";
import type { PowerSyncDatabase, SyncStatus } from "@powersync/web";

// The on-device copy of the signed-in user's data (offline-first, docs/powersync.md). PowerSync keeps it in a
// SQLite database in this window's storage (inside the Mac app's data folder), downloads the user's rows from
// the cloud and streams every change after that. Stage 1: download and keep in sync; the screens still read
// from the server, so nothing changes yet except that the data is here, offline, for the next stages.
//
// One database per user (sapienos-<user id>.db), opened once per window and kept across page navigations. Signing
// out deletes every local copy on the device (LocalDataSignedOut), so the next person can't read it.

const DB_PREFIX = "sapienos-";
const WORKER = "/@powersync/worker.js"; // copied into public/ by "powersync-web copy-assets" (prebuild/predev)

type G = typeof globalThis & { __sapienosLocal?: { userId: string; db: Promise<PowerSyncDatabase> } };
const g = globalThis as G;

async function openLocal(userId: string): Promise<PowerSyncDatabase> {
  const [{ PowerSyncDatabase }, { LocalSchema }] = await Promise.all([import("@powersync/web"), import("@/lib/local/schema")]);
  const db = new PowerSyncDatabase({
    schema: LocalSchema,
    database: { dbFilename: `${DB_PREFIX}${userId}.db`, worker: WORKER },
    sync: { worker: WORKER },
  });
  await db.init();
  // Readable as soon as it's open: connecting waits for the network, which may not be there (offline). It keeps
  // trying in the background and the status line says how it's going.
  void db
    .connect({
      // A short-lived token for this user from our server; PowerSync asks again before it runs out.
      async fetchCredentials() {
        const r = await fetch("/api/powersync/token", { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(15_000) });
        if (r.status === 401) return null; // signed out: stop syncing
        if (!r.ok) throw new Error(`token ${r.status}`);
        const { token, endpoint } = (await r.json()) as { token: string; endpoint: string };
        return { endpoint, token };
      },
      // Edits made on this device are sent to the server in stage 3; until then nothing is written locally.
      async uploadData() {},
    })
    .catch((e) => console.warn("[local data] couldn't connect:", e instanceof Error ? e.message : e));
  return db;
}

function localDatabase(userId: string): Promise<PowerSyncDatabase> {
  if (g.__sapienosLocal?.userId !== userId) {
    // Another account was signed in in this window before: close its copy (the sign-out page deletes it).
    void g.__sapienosLocal?.db.then((db) => db.close()).catch(() => {});
    g.__sapienosLocal = { userId, db: openLocal(userId) };
    g.__sapienosLocal.db.catch(() => {
      if (g.__sapienosLocal?.userId === userId) g.__sapienosLocal = undefined; // try again on the next page
    });
  }
  return g.__sapienosLocal.db;
}

export interface LocalState {
  status: "starting" | "connecting" | "syncing" | "synced" | "offline" | "error";
  // A complete copy is on this device (from this or an earlier session), so screens can read it even while it
  // checks for newer changes.
  hasCopy: boolean;
  progress: number | null; // 0..1 during the first download
  lastSyncedAt: Date | null;
  db: PowerSyncDatabase | null;
}
const LocalContext = createContext<LocalState | null>(null);
export const useLocalData = () => useContext(LocalContext);

function describe(s: SyncStatus): Omit<LocalState, "db"> {
  const base = { hasCopy: Boolean(s.hasSynced), lastSyncedAt: s.lastSyncedAt ?? null, progress: null };
  // A "download" with nothing to fetch is just the check after (re)connecting, not progress worth showing.
  const p = s.downloadProgress && s.downloadProgress.totalOperations > 0 ? s.downloadProgress : null;
  if (s.downloadError && !s.connected) return { ...base, status: s.hasSynced ? "offline" : "error" };
  if (!s.connected && !s.connecting) return { ...base, status: s.hasSynced ? "offline" : "starting" };
  if (!s.connected) return { ...base, status: s.hasSynced ? "connecting" : "starting" };
  if (!s.hasSynced || (p && p.downloadedFraction < 1)) return { ...base, status: "syncing", progress: p ? p.downloadedFraction : null };
  return { ...base, status: "synced" };
}

export function LocalDataProvider({ userId, children }: { userId: string; children: React.ReactNode }) {
  const [state, setState] = useState<LocalState>({ status: "starting", hasCopy: false, progress: null, lastSyncedAt: null, db: null });
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    localDatabase(userId)
      .then((db) => {
        if (gone) return;
        const update = (s: SyncStatus) => setState({ ...describe(s), db });
        update(db.currentStatus);
        off = db.registerListener({ statusChanged: update });
      })
      .catch((e) => {
        console.warn("[local data] couldn't start:", e instanceof Error ? e.message : e);
        if (!gone) setState((x) => ({ ...x, status: "error" }));
      });
    return () => {
      gone = true;
      off?.();
    };
  }, [userId]);
  return <LocalContext.Provider value={state}>{children}</LocalContext.Provider>;
}

// A small line in the sidebar: where the on-device copy stands.
export function LocalDataStatus() {
  const s = useLocalData();
  if (!s) return null;
  const text =
    s.status === "syncing"
      ? s.progress !== null
        ? `Saving to this Mac · ${Math.floor(s.progress * 100)}%`
        : "Saving to this Mac…"
      : s.status === "synced"
        ? "Saved on this Mac · live"
        : s.status === "offline"
          ? "Offline · using the copy on this Mac"
          : s.status === "connecting"
            ? "Connecting… · using the copy on this Mac"
          : s.status === "error"
            ? "Couldn't save a copy on this Mac"
            : "Preparing the copy on this Mac…";
  return (
    <div className={`local-status ${s.status}`} title={s.lastSyncedAt ? `Last synced ${s.lastSyncedAt.toLocaleString()}` : undefined}>
      <i aria-hidden="true" />
      {text}
    </div>
  );
}

// Rendered on the signed-out pages: deletes every on-device copy, so nothing of a signed-out account stays readable.
export function LocalDataSignedOut() {
  useEffect(() => {
    (async () => {
      const open = g.__sapienosLocal;
      g.__sapienosLocal = undefined;
      if (open) await open.db.then((db) => db.disconnectAndClear().then(() => db.close())).catch(() => {});
      const all = (await indexedDB.databases?.().catch(() => [])) ?? [];
      for (const d of all) if (d.name?.startsWith(DB_PREFIX)) indexedDB.deleteDatabase(d.name);
      // The Mac app's offline page and code (public/sw.js).
      for (const k of (await caches?.keys().catch(() => [])) ?? []) if (k.startsWith("sapienos-")) await caches.delete(k);
      for (const r of (await navigator.serviceWorker?.getRegistrations().catch(() => [])) ?? []) await r.unregister();
    })();
  }, []);
  return null;
}
