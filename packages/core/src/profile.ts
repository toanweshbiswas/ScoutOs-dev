import {
  LIST_FIELDS,
  SCALAR_FIELDS,
  type EducationItem,
  type FieldName,
  type LinkedInProfile,
  type Source,
  type WorkItem,
} from "./types.ts";

export interface EnrichmentRow {
  field_name: string;
  value: unknown;
  source: Source;
  priority: number;
  fetched_at: string | Date;
}

export interface Override {
  field_name: string;
  value: unknown;
}

export interface BuiltProfile {
  first_name: string | null;
  last_name: string | null;
  display_name: string | null;
  headline: string | null;
  location: string | null;
  bio: string | null;
  avatar_url: string | null;
  work_history: WorkItem[];
  education: EducationItem[];
  current_company: string | null;
  field_sources: Partial<Record<FieldName, Source>>;
}

const time = (d: string | Date) => (d instanceof Date ? d.getTime() : Date.parse(d));

// Highest priority wins; ties go to the most recently fetched. Overrides beat everything.
// Lists are taken whole from one source, never merged item by item across sources.
export function buildProfile(rows: EnrichmentRow[], overrides: Override[] = []): BuiltProfile {
  const winner = new Map<string, EnrichmentRow>();
  for (const r of rows) {
    const cur = winner.get(r.field_name);
    if (!cur || r.priority > cur.priority || (r.priority === cur.priority && time(r.fetched_at) > time(cur.fetched_at))) {
      winner.set(r.field_name, r);
    }
  }
  const ov = new Map(overrides.map((o) => [o.field_name, o.value]));
  const field_sources: BuiltProfile["field_sources"] = {};
  const pick = <T>(f: FieldName): T | null => {
    if (ov.has(f)) {
      field_sources[f] = "manual";
      return ov.get(f) as T;
    }
    const w = winner.get(f);
    if (!w) return null;
    field_sources[f] = w.source;
    return w.value as T;
  };

  const first_name = pick<string>("first_name");
  const last_name = pick<string>("last_name");
  const work_history = sortWork(pick<WorkItem[]>("experience") ?? []);
  const education = pick<EducationItem[]>("education") ?? [];
  const display = [first_name, last_name].filter(Boolean).join(" ");

  return {
    first_name,
    last_name,
    display_name: display || null,
    headline: pick("headline"),
    location: pick("location"),
    bio: pick("bio"),
    avatar_url: pick("avatar_url"),
    work_history,
    education,
    current_company: work_history.find((w) => w.end_date === null)?.company ?? null,
    field_sources,
  };
}

// Current roles first, then by start date, newest first.
function sortWork(items: WorkItem[]): WorkItem[] {
  return [...items].sort((a, b) => {
    if ((a.end_date === null) !== (b.end_date === null)) return a.end_date === null ? -1 : 1;
    return (b.start_date ?? "").localeCompare(a.start_date ?? "");
  });
}

// Turns a fetched LinkedIn profile into one enrichment value per field. Fields LinkedIn didn't return
// (partial sections) are left out so they don't overwrite good data with empties.
export function linkedInFields(p: LinkedInProfile): Partial<Record<FieldName, unknown>> {
  const out: Partial<Record<FieldName, unknown>> = {};
  for (const f of SCALAR_FIELDS) if (f !== "bio" && p[f] !== null) out[f] = p[f];
  // Only write bio when a client actually fetched the About section (about === false). Newer clients don't
  // fetch it (about is undefined), so the stored bio is left untouched rather than cleared.
  if (p.partial_sections.about === false) out.bio = p.bio ?? null;
  if (!p.partial_sections.experience) out.experience = p.experience;
  if (!p.partial_sections.education) out.education = p.education;
  return out;
}

export interface Change {
  field_name: FieldName;
  kind: "added" | "changed" | "removed";
  old_value: unknown;
  new_value: unknown;
  composite_key: string;
  is_notable: boolean;
}

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

// Values round-trip through Postgres jsonb, which reorders object keys, so compare structurally.
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}
const workKey = (w: WorkItem) => `${norm(w.company)}|${norm(w.role)}`;
const eduKey = (e: EducationItem) => `${norm(e.school)}|${norm(e.degree)}`;

// Diff one source's previous value for a field against its new value.
// First sight of a field (old undefined) is not a change: that's the initial import.
export function diffField(field: FieldName, oldV: unknown, newV: unknown): Change[] {
  if (oldV === undefined) return [];
  if ((LIST_FIELDS as readonly string[]).includes(field)) {
    const key = field === "experience" ? workKey : eduKey;
    const before = new Map(((oldV ?? []) as (WorkItem & EducationItem)[]).map((x) => [key(x), x]));
    const after = new Map(((newV ?? []) as (WorkItem & EducationItem)[]).map((x) => [key(x), x]));
    const out: Change[] = [];
    for (const [k, x] of after) {
      const prev = before.get(k);
      if (!prev) {
        const isCurrentJob = field === "experience" && x.end_date === null;
        out.push({ field_name: field, kind: "added", old_value: null, new_value: x, composite_key: k, is_notable: isCurrentJob });
      } else if (!same(prev, x)) {
        const leftJob = field === "experience" && prev.end_date === null && x.end_date !== null;
        out.push({ field_name: field, kind: "changed", old_value: prev, new_value: x, composite_key: k, is_notable: leftJob });
      }
    }
    for (const [k, x] of before) {
      if (!after.has(k)) out.push({ field_name: field, kind: "removed", old_value: x, new_value: null, composite_key: k, is_notable: false });
    }
    return out;
  }
  if (same(oldV ?? null, newV ?? null)) return [];
  const kind = oldV == null ? "added" : newV == null ? "removed" : "changed";
  return [{ field_name: field, kind, old_value: oldV ?? null, new_value: newV ?? null, composite_key: "", is_notable: field === "location" && kind === "changed" }];
}
