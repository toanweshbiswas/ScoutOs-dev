import { betweenRoles, classifyChanges, detectInstitutes, isFounderSignal, looksLikeFounder, type BetweenRoles, type ChangeRow, type Signal, type SignalType, type WorkItem } from "@mesh/core";

// The people list's model, shared by the server (lib/feed.ts, lib/crm.ts) and the Mac app's on-device copy
// (lib/local/people.ts), so both build exactly the same list. Pure: no database, no server-only imports.

export interface PersonRef {
  id: string;
  name: string;
  avatarId: string | null;
}

export type Strength = "high" | "medium" | "low";

export interface StrengthInputs {
  starred: boolean;
  recentNotes: number; // last 180 days
  keep: boolean;
  cadenceGroup: boolean;
  reminder: boolean;
}

// How close you are, from what the app sees you do: stars, recent notes, keep-in-touch, a group's rhythm, reminders.
export function strengthOf(s: StrengthInputs): Strength {
  const score = (s.starred ? 2 : 0) + Math.min(s.recentNotes, 3) + (s.keep ? 1 : 0) + (s.cadenceGroup ? 1 : 0) + (s.reminder ? 1 : 0);
  return score >= 3 ? "high" : score >= 1 ? "medium" : "low";
}

export interface PersonRow extends PersonRef {
  headline: string | null;
  location: string | null;
  starred: boolean;
  founder: boolean;
  between: BetweenRoles | null; // every role on their profile has ended and nothing new is listed (see @mesh/core)
  alumni: string[]; // elite institutes named in the headline (and education, where loaded): the "Elite alumni" group
  lastSignalAt: Date | null;
  fetched: boolean;
  hasNotes: boolean;
  signalTypes: SignalType[];
  skills: string[];
  strength: Strength;
  createdAt: Date;
  hay: string;
}

// One contact as the people query returns it (server Postgres or the on-device SQLite copy).
export interface PersonRaw {
  id: string;
  name: string | null;
  slug: string | null;
  headline: string | null;
  location: string | null;
  avatar_id: string | null;
  starred: boolean;
  fetched: boolean;
  partial: boolean; // fetched, but LinkedIn held back some sections
  has_notes: boolean;
  work: WorkItem[] | null;
  skills: string[] | null;
  recent_notes: number;
  keep: boolean;
  cadence_group: boolean;
  reminder: boolean;
  created_at: Date | string;
}

// One person's refresh: every field change written in the same minute, which is one feed card.
export interface ChangeBatch {
  contact_id: string;
  at: Date | string;
  name: string | null;
  avatar_id: string | null;
  location: string | null;
  rows: ChangeRow[];
}

export interface PersonSignal {
  key: string;
  at: Date;
  person: PersonRef & { location: string | null };
  signal: Signal;
  founder: boolean;
}

// The feed's signal cards from change batches (no "done" state, which is per user and kept elsewhere).
export function signalsFrom(batches: ChangeBatch[]): PersonSignal[] {
  const out: PersonSignal[] = [];
  for (const b of batches) {
    const signal = classifyChanges(b.rows);
    if (!signal) continue;
    out.push({
      key: `c:${b.contact_id}:${new Date(b.at).toISOString().slice(0, 16)}`,
      at: new Date(b.at),
      person: { id: b.contact_id, name: b.name ?? "Unnamed", avatarId: b.avatar_id, location: b.location },
      signal,
      founder: isFounderSignal(signal),
    });
  }
  return out;
}

// The last word with a letter in it: "Riya Kapoor ." sorts under K, not under ".".
export const lastName = (n: string) => n.trim().split(/\s+/).filter((w) => /\p{L}/u.test(w)).at(-1) ?? n;

// The people list from contacts and the feed's signals, sorted by last name.
export function buildPeople(rows: PersonRaw[], signals: { at: Date; person: { id: string }; signal: Signal; founder: boolean }[]): PersonRow[] {
  const bySignal = new Map<string, { at: Date; founder: boolean; types: SignalType[] }>();
  for (const i of signals) {
    const cur = bySignal.get(i.person.id);
    bySignal.set(i.person.id, {
      at: cur && cur.at > i.at ? cur.at : i.at,
      founder: Boolean(cur?.founder) || i.founder,
      types: [...(cur?.types ?? []), i.signal.type],
    });
  }
  return rows
    .map((r) => {
      const s = bySignal.get(r.id);
      const name = r.name ?? r.slug ?? "Unnamed";
      const work = (r.work ?? []).map((w) => `${w.role ?? ""} ${w.company}`).join(" ");
      const skills = r.skills ?? [];
      const alumni = detectInstitutes(r.headline);
      return {
        id: r.id,
        name,
        avatarId: r.avatar_id,
        headline: r.headline,
        location: r.location,
        starred: r.starred,
        founder: Boolean(s?.founder) || looksLikeFounder(r.headline),
        // Only from a complete profile: a partial one may be missing the current role.
        between: r.fetched && !r.partial ? betweenRoles(r.work, r.headline) : null,
        alumni,
        lastSignalAt: s?.at ?? null,
        fetched: r.fetched,
        hasNotes: r.has_notes,
        signalTypes: s?.types ?? [],
        skills,
        strength: strengthOf({ starred: r.starred, recentNotes: r.recent_notes, keep: r.keep, cadenceGroup: r.cadence_group, reminder: r.reminder }),
        createdAt: new Date(r.created_at),
        hay: `${name} ${r.headline ?? ""} ${work} ${r.location ?? ""} ${skills.join(" ")} ${alumni.join(" ")}`.toLowerCase(),
      };
    })
    // The id breaks ties between people with the same name, so every copy of the list orders them the same way.
    .sort((a, b) => lastName(a.name).localeCompare(lastName(b.name)) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export interface DuplicateSet {
  key: string;
  people: PersonRow[];
}

// "Rahul ." and "Rahul", "Manu Kumar Jain" and "Manu Jain", "Vimal Singh Singh Rathore" and "Vimal Rathore":
// the same first and last word once punctuation, emoji, initials and repeated words are dropped.
export function nameKey(name: string): string | null {
  const words = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .split(/[\s,|·\-–—]+/)
    .map((w) => w.replace(/[^\p{L}]/gu, ""))
    .filter((w) => w.length > 1 && !["dr", "mr", "ms", "mrs", "ca", "cfa", "phd", "mba"].includes(w));
  const uniq = words.filter((w, i) => words.indexOf(w) === i);
  if (!uniq.length) return null;
  return uniq.length === 1 ? uniq[0] : `${uniq[0]} ${uniq.at(-1)}`;
}

// Possible duplicates among people, leaving out the sets the user said are different people.
export function groupDuplicates(people: PersonRow[], ignored: Set<string>): DuplicateSet[] {
  const by = new Map<string, PersonRow[]>();
  for (const p of people) {
    const k = nameKey(p.name);
    // A lone first name is too weak to suggest on its own unless the whole name matches exactly.
    if (!k) continue;
    const key = k.includes(" ") ? k : `=${p.name.trim().toLowerCase().replace(/[^\p{L}\s]/gu, "").trim()}`;
    by.set(key, [...(by.get(key) ?? []), p]);
  }
  const sets: DuplicateSet[] = [];
  for (const group of by.values()) {
    if (group.length < 2) continue;
    const key = group.map((p) => p.id).sort().join(",");
    if (ignored.has(key)) continue;
    sets.push({ key, people: group });
  }
  return sets.sort((a, b) => b.people.length - a.people.length || a.people[0].name.localeCompare(b.people[0].name));
}

// Group colours (shown on group chips everywhere).
export const GROUP_COLORS = {
  amber: "#f5b84a", orange: "#f08a3e", red: "#e5534b", pink: "#e0618f", lilac: "#b9a2d8", periwinkle: "#8a9bd6",
  sky: "#4a9fd4", blue: "#1f7fc4", slate: "#7b9fb0", teal: "#3fb2b5", green: "#6cbb55", emerald: "#2f9d62",
  grey: "#9a9a9a", graphite: "#6b6b6b", charcoal: "#474747",
} as const;
export type GroupColor = keyof typeof GROUP_COLORS;

// Same query language as the design's search tips: plain words, [a b] for either, -word to exclude,
// and keywords founder / left / headline / notes / starred.
export function searchPeople(rows: PersonRow[], q: string): PersonRow[] {
  const tokens = q.toLowerCase().match(/\[[^\]]*\]|-?"[^"]*"|\S+/g) ?? [];
  if (!tokens.length) return [];
  return rows.filter((p) =>
    tokens.every((t) => {
      if (t.startsWith("[")) return t.slice(1, -1).split(/\s+/).filter(Boolean).some((o) => p.hay.includes(o));
      const neg = t.startsWith("-");
      const w = (neg ? t.slice(1) : t).replace(/"/g, "");
      if (!w) return true;
      const hit =
        w === "founder" ? p.founder
        : w === "left" ? p.signalTypes.includes("left")
        : w === "headline" ? p.signalTypes.includes("headline")
        : w === "notes" ? p.hasNotes
        : w === "starred" ? p.starred
        : w === "between" ? Boolean(p.between)
        : w === "alumni" || w === "elite" ? p.alumni.length > 0
        : p.hay.includes(w);
      return neg ? !hit : hit;
    }),
  );
}

// Reconnect rhythms offered for a group or a person, in days; null turns it off.
export const CADENCES: { days: number | null; label: string; short: string }[] = [
  { days: 7, label: "Every week", short: "Wk" },
  { days: 30, label: "Every month", short: "Mo" },
  { days: 90, label: "Every quarter", short: "Qr" },
  { days: 365, label: "Every year", short: "Yr" },
  { days: null, label: "No reminders", short: "Off" },
];

export interface NoteRow {
  id: string;
  body: string;
  createdAt: Date;
  person: PersonRef;
}

// The people picker (add to a group, related people): the starred with nothing typed, else best matches by name
// first, then anyone the search finds.
export function pickPeople(all: PersonRow[], q: string): PersonRef[] {
  const t = q.trim().toLowerCase();
  const ref = ({ id, name, avatarId }: PersonRow) => ({ id, name, avatarId });
  if (!t) return all.filter((p) => p.starred).slice(0, 8).map(ref);
  const byName = all.filter((p) => p.name.toLowerCase().includes(t));
  const rest = byName.length >= 8 ? [] : searchPeople(all, t).filter((p) => !byName.includes(p));
  return [...byName, ...rest].slice(0, 8).map(ref);
}
