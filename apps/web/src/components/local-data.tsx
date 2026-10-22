"use client";

import { createContext, useContext, useEffect, useState } from "react";
import type { PowerSyncDatabase, SyncStatus } from "@powersync/web";
import { LOCAL_COOKIE } from "@/lib/local-mode";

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
  const open = async (multiTab: boolean) => {
    const db = new PowerSyncDatabase({
      schema: LocalSchema,
      // One copy shared by every tab (a shared worker) where the browser allows it; else one per tab.
      database: { dbFilename: `${DB_PREFIX}${userId}.db`, worker: WORKER, ...(multiTab ? {} : { enableMultiTabs: false }) },
      sync: { worker: WORKER },
    });
    try {
      await db.init();
      return db;
    } catch (e) {
      await db.close().catch(() => {});
      throw e;
    }
  };
  const db = await open(true).catch((e) => {
    console.warn("[local data] shared copy unavailable, opening one for this tab:", e instanceof Error ? e.message : e);
    return open(false);
  });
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
      // Edits made on this Mac (lib/local/edits.ts), oldest first, in batches; the server applies them and keeps the
      // newest change to each field (app/api/powersync/upload). Until it answers they stay queued here, across
      // restarts and while offline or signed out, and PowerSync tries again.
      async uploadData(database) {
        const batch = await database.getCrudBatch(200);
        if (!batch) return;
        const ops = batch.crud.map((e) => ({ op: e.op, table: e.table, id: e.id, data: e.opData, at: editTime(e.metadata) }));
        const r = await fetch("/api/powersync/upload", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ops }),
          credentials: "same-origin",
          signal: AbortSignal.timeout(30_000),
        });
        if (!r.ok) throw new Error(`upload ${r.status}`);
        const res = (await r.json()) as { skipped?: { index: number; reason: string }[] };
        for (const x of res.skipped ?? []) console.warn("[local data] an edit couldn't be saved:", ops[x.index]?.table, x.reason);
        await batch.complete();
      },
    })
    .catch((e) => console.warn("[local data] couldn't connect:", e instanceof Error ? e.message : e));
  return db;
}

const editTime = (metadata?: string) => {
  try {
    return metadata ? (JSON.parse(metadata) as { at?: string }).at : undefined;
  } catch {
    return undefined;
  }
};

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
  pending: number; // edits made here, not uploaded yet
  userId: string;
  device: "Mac" | "browser"; // for the words: "Saved on this Mac", "Saved in this browser"
  db: PowerSyncDatabase | null;
}
const LocalContext = createContext<LocalState | null>(null);
export const useLocalData = () => useContext(LocalContext);

function describe(s: SyncStatus): Omit<LocalState, "db" | "pending" | "userId" | "device"> {
  const base = { hasCopy: Boolean(s.hasSynced), lastSyncedAt: s.lastSyncedAt ?? null, progress: null };
  // A "download" with nothing to fetch is just the check after (re)connecting, not progress worth showing.
  const p = s.downloadProgress && s.downloadProgress.totalOperations > 0 ? s.downloadProgress : null;
  if (s.downloadError && !s.connected) return { ...base, status: s.hasSynced ? "offline" : "error" };
  if (!s.connected && !s.connecting) return { ...base, status: s.hasSynced ? "offline" : "starting" };
  if (!s.connected) return { ...base, status: s.hasSynced ? "connecting" : "starting" };
  if (!s.hasSynced || (p && p.downloadedFraction < 1)) return { ...base, status: "syncing", progress: p ? p.downloadedFraction : null };
  return { ...base, status: "synced" };
}

export function LocalDataProvider({ userId, device, children }: { userId: string; device: "Mac" | "browser"; children: React.ReactNode }) {
  const [state, setState] = useState<LocalState>({ status: "starting", hasCopy: false, progress: null, lastSyncedAt: null, pending: 0, userId, device, db: null });
  // A browser draws its screens from the copy once the copy is complete (lib/local-mode.ts); the proxy reads this.
  useEffect(() => {
    if (device !== "browser" || state.status === "starting") return;
    const ready = state.hasCopy && state.status !== "error";
    document.cookie = `${LOCAL_COOKIE}=${ready ? "1; max-age=31536000" : "; max-age=0"}; path=/; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
  }, [device, state.hasCopy, state.status]);
  useEffect(() => {
    let off: (() => void) | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let gone = false;
    localDatabase(userId)
      .then((db) => {
        if (gone) return;
        const update = (s: SyncStatus) => setState((x) => ({ ...x, ...describe(s), userId, device, db }));
        update(db.currentStatus);
        off = db.registerListener({ statusChanged: update });
        // How many edits are waiting to upload (shown in the status line).
        const count = () =>
          db
            .getUploadQueueStats()
            .then((q) => !gone && setState((x) => (x.pending === q.count ? x : { ...x, pending: q.count })))
            .catch(() => {});
        void count();
        timer = setInterval(count, 2000);
      })
      .catch((e) => {
        console.warn("[local data] couldn't start:", e instanceof Error ? e.message : e);
        if (!gone) setState((x) => ({ ...x, status: "error" }));
      });
    return () => {
      gone = true;
      off?.();
      clearInterval(timer);
    };
  }, [userId, device]);
  return <LocalContext.Provider value={state}>{children}</LocalContext.Provider>;
}

// A small line in the sidebar: where the on-device copy stands.
export const onDevice = (s: Pick<LocalState, "device"> | null) => (s?.device === "browser" ? "in this browser" : "on this Mac");
export const toDevice = (s: Pick<LocalState, "device"> | null) => (s?.device === "browser" ? "to this browser" : "to this Mac");

export function LocalDataStatus() {
  const s = useLocalData();
  if (!s) return null;
  const edits = `${s.pending} ${s.pending === 1 ? "edit" : "edits"}`;
  const text =
    s.status === "offline" || s.status === "connecting"
      ? `${s.status === "offline" ? "Offline" : "Connecting…"} · ${s.pending ? `${edits} saved here, uploading when online` : `using the copy ${onDevice(s)}`}`
      : s.status === "syncing"
        ? s.progress !== null
          ? `Saving ${toDevice(s)} · ${Math.floor(s.progress * 100)}%`
          : `Saving ${toDevice(s)}…`
        : s.status === "synced"
          ? s.pending
            ? `Saved ${onDevice(s)} · uploading ${edits}`
            : `Saved ${onDevice(s)} · live`
          : s.status === "error"
            ? `Couldn't save a copy ${onDevice(s)}`
            : `Preparing the copy ${onDevice(s)}…`;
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
      document.cookie = `${LOCAL_COOKIE}=; max-age=0; path=/`;
      // The kept app page and code (public/sw.js).
      for (const k of (await caches?.keys().catch(() => [])) ?? []) if (k.startsWith("sapienos-")) await caches.delete(k);
      for (const r of (await navigator.serviceWorker?.getRegistrations().catch(() => [])) ?? []) await r.unregister();
    })();
  }, []);
  return null;
}
