import { betweenRoles, hasEliteInstitute, looksLikeFounder, type SignalType, type WorkItem } from "@mesh/core";
import { signalsFrom, type ChangeBatch, type PersonRef, type PersonSignal } from "./people-model";
import { fmtWhen } from "./zone";

// Home's model, shared by the server (lib/feed.ts, lib/crm.ts) and the Mac app's on-device copy
// (lib/local/home.ts): the feed's cards, the sidebar's counts, reconnect suggestions and the run's status line.
// Pure: no database, no server-only imports.

export type FeedFilter = "all" | SignalType | "new" | "founder";
export const FEED_FILTERS: FeedFilter[] = ["all", "headline", "job", "left", "promo", "new", "founder"];

export type FeedItem =
  | (PersonSignal & { kind: "signal"; done: boolean })
  | { key: string; kind: "new"; at: Date; done: boolean; people: PersonRef[] };

// One day's new connections, newest first.
export interface NewConnectionsDay {
  day: string; // YYYY-MM-DD
  at: Date | string;
  people: PersonRef[];
}

export function buildFeed(batches: ChangeBatch[], fresh: NewConnectionsDay[], doneKeys: Set<string>): FeedItem[] {
  const items: FeedItem[] = signalsFrom(batches).map((i) => ({ ...i, kind: "signal" as const, done: doneKeys.has(i.key) }));
  for (const f of fresh) {
    const key = `n:${f.day}`;
    items.push({ key, kind: "new", at: new Date(f.at), done: doneKeys.has(key), people: f.people });
  }
  return items.sort((a, b) => b.at.getTime() - a.at.getTime());
}

export function filterFeed(items: FeedItem[], f: FeedFilter): FeedItem[] {
  if (f === "all") return items;
  if (f === "new") return items.filter((i) => i.kind === "new");
  if (f === "founder") return items.filter((i) => i.kind === "signal" && i.founder);
  return items.filter((i) => i.kind === "signal" && i.signal.type === f);
}

export function feedCounts(items: FeedItem[]): Record<FeedFilter, number> {
  return Object.fromEntries(FEED_FILTERS.map((f) => [f, filterFeed(items, f).length])) as Record<FeedFilter, number>;
}

// The sidebar's numbers: everyone current, the starred, and founder watch (a founder signal in the feed, or a
// headline that says so; the same rule as the people list).
export interface NavCounts {
  people: number;
  starred: number;
  founders: number;
  between: number; // between roles (@mesh/core betweenRoles)
  alumni: number; // headline names an elite institute (@mesh/core detectInstitutes)
}

// `work` is only sent for complete profiles that may be between roles (the query leaves out anyone with a current
// job); the rule itself is betweenRoles, as in the people list.
export function navCounts(rows: { id: string; headline: string | null; starred: boolean; work: WorkItem[] | null }[], feed: FeedItem[]): NavCounts {
  const founderSignal = new Set(feed.flatMap((i) => (i.kind === "signal" && i.founder ? [i.person.id] : [])));
  return {
    people: rows.length,
    starred: rows.filter((r) => r.starred).length,
    founders: rows.filter((r) => founderSignal.has(r.id) || looksLikeFounder(r.headline)).length,
    between: rows.filter((r) => r.work && betweenRoles(r.work, r.headline)).length,
    alumni: rows.filter((r) => hasEliteInstitute(r.headline)).length,
  };
}

// ───────────── reconnect suggestions ─────────────

export interface ReconnectDue extends PersonRef {
  everyDays: number;
  lastTouch: Date;
}

// People with a rhythm (their own keep-in-touch, or a group's) whose last touch is older than the rhythm, longest
// waiting first.
export function dueReconnects(rows: { id: string; name: string | null; avatar_id: string | null; every_days: number; last_touch: Date | string }[]): ReconnectDue[] {
  const now = Date.now();
  return rows
    .filter((r) => new Date(r.last_touch).getTime() + r.every_days * 86_400_000 <= now)
    .sort((a, b) => new Date(a.last_touch).getTime() - new Date(b.last_touch).getTime() || (a.id < b.id ? -1 : 1))
    .map((r) => ({ id: r.id, name: r.name ?? "Unnamed", avatarId: r.avatar_id, everyDays: r.every_days, lastTouch: new Date(r.last_touch) }));
}

// A "reflect on your relationship with…" card: people whose reconnect rhythm has come due, three to a card.
export type ReconnectItem = { key: string; kind: "reconnect"; at: Date; done: boolean; people: (PersonRef & { everyDays: number })[] };

// A card is done once marked; their rhythm restarts then, so they drop off.
export function reconnectCards(due: ReconnectDue[], today: string, doneKeys: Set<string>): ReconnectItem[] {
  const cards: ReconnectItem[] = [];
  for (let i = 0; i < due.length; i += 3) {
    const people = due.slice(i, i + 3);
    const key = `r:${today}:${people.map((p) => p.id.slice(0, 8)).join("-")}`;
    cards.push({ key, kind: "reconnect", at: new Date(Date.now() - i * 60_000), done: doneKeys.has(key), people });
  }
  return cards;
}

// ───────────── the run's status line ─────────────

export interface RunStatusInput {
  status: string;
  userPaused: boolean;
  pausedUntil: Date | null;
  fetchedToday: number;
  dailyCap: number;
  queued: number;
  connectionsTotal: number | null;
  connectionsSynced: number;
  syncing: boolean;
  pace: string;
  timeZone: string;
}

export function runStatus(run: RunStatusInput): { text: string; paused: boolean } {
  if (run.userPaused) return { text: "Paused until you resume", paused: true };
  if (run.status === "needs_auth") return { text: "Signed out of LinkedIn: sign in again in the app", paused: true };
  if (run.pausedUntil) return { text: `LinkedIn asked us to slow down · resumes ${fmtWhen(run.pausedUntil, run.timeZone)}`, paused: true };
  if (run.status === "disconnected") return { text: "LinkedIn not connected: see Connect LinkedIn above", paused: true };
  if (run.syncing) return { text: `Importing connections · ${run.connectionsSynced}${run.connectionsTotal ? ` of ${run.connectionsTotal}` : ""}`, paused: false };
  if (run.fetchedToday >= run.dailyCap) return { text: "Daily limit reached · continues tomorrow", paused: true };
  if (run.queued > 0) return { text: `Fetching full profiles · ${run.pace} · ${run.queued} waiting`, paused: false };
  return { text: "Up to date", paused: false };
}
