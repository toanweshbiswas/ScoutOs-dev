import type { EducationItem, WorkItem } from "@mesh/core";
import { strengthOf, type PersonRef, type PersonSignal, type Strength } from "./people-model";

// A person's page and panel model, shared by the server (lib/feed.ts loadPerson) and the Mac app's on-device
// copy (lib/local/person.ts), so both show exactly the same person. Pure: no database, no server-only imports.

export type RecheckTier = "close" | "active" | "everyone";

export type PersonSignalItem = PersonSignal & { kind: "signal"; done: boolean };

export interface PersonPage {
  id: string;
  name: string;
  avatarId: string | null;
  headline: string | null;
  location: string | null;
  bio: string | null;
  work: WorkItem[];
  education: EducationItem[];
  linkedinUrl: string | null;
  connectedAt: Date | null;
  createdAt: Date;
  starred: boolean;
  keepEveryDays: number | null;
  reminder: { id: string; dueAt: Date } | null;
  notes: { id: string; body: string; createdAt: Date }[];
  signals: PersonSignalItem[];
  fieldSources: Record<string, string>;
  fetchedAt: Date | null;
  partial: boolean;
  job: { status: string; error: string | null } | null;
  recheck: { tier: RecheckTier; dueAt: Date } | null;
  skills: string[];
  strength: Strength;
  groups: { id: string; name: string; color: string }[];
  related: PersonRef[];
  archived: boolean;
  mergedInto: string | null;
}

// What loadPerson reads, from either database. Dates may arrive as Date (Postgres) or ISO text (the device copy).
type D = Date | string;
export interface PersonParts {
  c: {
    id: string;
    created_at: D;
    starred: boolean;
    name: string | null;
    headline: string | null;
    location: string | null;
    bio: string | null;
    avatar_id: string | null;
    work: WorkItem[] | null;
    education: EducationItem[] | null;
    field_sources: Record<string, string> | null;
    fetched_at: D | null;
    partial: boolean | null;
    archived: boolean;
    merged_into: string | null;
  };
  li: { value: string; match_key: string; connected_at: D | null } | null;
  notes: { id: string; body: string; created_at: D }[];
  reminder: { id: string; due_at: D } | null;
  keep: { every_days: number } | null;
  job: { status: string; error: string | null } | null;
  signals: PersonSignalItem[];
  recheck: { tier: RecheckTier; dueAt: D } | null;
  skills: string[] | null;
  groups: { id: string; name: string; color: string; cadence_days: number | null }[];
  related: PersonRef[];
}

const date = (v: D) => new Date(v);

export function buildPersonPage(x: PersonParts): PersonPage {
  const { c, li, notes, reminder, keep, groups } = x;
  const notesRecent = notes.filter((n) => Date.now() - date(n.created_at).getTime() < 180 * 86_400_000).length;
  return {
    id: c.id,
    name: c.name ?? li?.match_key ?? "Unnamed",
    avatarId: c.avatar_id,
    headline: c.headline,
    location: c.location,
    bio: c.bio,
    work: c.work ?? [],
    education: c.education ?? [],
    linkedinUrl: li?.value ?? null,
    connectedAt: li?.connected_at ? date(li.connected_at) : null,
    createdAt: date(c.created_at),
    starred: c.starred,
    keepEveryDays: keep?.every_days ?? null,
    reminder: reminder ? { id: reminder.id, dueAt: date(reminder.due_at) } : null,
    notes: notes.map((n) => ({ id: n.id, body: n.body, createdAt: date(n.created_at) })),
    signals: x.signals,
    fieldSources: c.field_sources ?? {},
    fetchedAt: c.fetched_at ? date(c.fetched_at) : null,
    partial: Boolean(c.partial),
    job: x.job,
    recheck: x.recheck ? { tier: x.recheck.tier, dueAt: date(x.recheck.dueAt) } : null,
    skills: x.skills ?? [],
    strength: strengthOf({
      starred: c.starred,
      recentNotes: notesRecent,
      keep: Boolean(keep),
      cadenceGroup: groups.some((g) => g.cadence_days !== null),
      reminder: Boolean(reminder),
    }),
    groups: groups.map((g) => ({ id: g.id, name: g.name, color: g.color })),
    related: x.related,
    archived: c.archived,
    mergedInto: c.merged_into,
  };
}

// The re-check schedule (lib/recheck.ts), for code without the database: which tier someone is in and when their
// profile is fetched again. Only fetched, current contacts with a LinkedIn profile get one.
export interface RecheckRules {
  everyDays: Record<RecheckTier, number>;
  activeWindowDays: number;
}

export function recheckFor(
  rules: RecheckRules,
  x: { fetchedAt: D | null; archived: boolean; merged: boolean; hasLinkedIn: boolean; starred: boolean; keep: boolean; lastActivityAt: D | null },
): { tier: RecheckTier; dueAt: Date } | null {
  if (!x.fetchedAt || x.archived || x.merged || !x.hasLinkedIn) return null;
  const recent = x.lastActivityAt !== null && Date.now() - date(x.lastActivityAt).getTime() < rules.activeWindowDays * 86_400_000;
  const tier: RecheckTier = x.starred || x.keep ? "close" : recent ? "active" : "everyone";
  return { tier, dueAt: new Date(date(x.fetchedAt).getTime() + rules.everyDays[tier] * 86_400_000) };
}
