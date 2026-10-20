import type { WorkItem } from "./types.ts";

// Turns raw field changes (enrichment_changelog rows) into the feed's "signals": headline change,
// job change, promotion, left a role. Pure functions, shared by the server and tests.

export type DiffPart = { t: "same" | "ins" | "del"; s: string };

// Word-level LCS diff: removed words struck through, added words highlighted.
export function diffWords(a: string, b: string): DiffPart[] {
  const A = a.match(/\S+\s*/g) ?? [];
  const B = b.match(/\S+\s*/g) ?? [];
  const n = A.length;
  const m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[i].trim() === B[j].trim() ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffPart[] = [];
  const push = (t: DiffPart["t"], s: string) => {
    const last = out[out.length - 1];
    if (last && last.t === t) last.s += s;
    else out.push({ t, s });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i].trim() === B[j].trim()) {
      push("same", B[j]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) push("del", A[i++]);
    else push("ins", B[j++]);
  }
  while (i < n) push("del", A[i++]);
  while (j < m) push("ins", B[j++]);
  return out;
}

export type SignalType = "headline" | "job" | "promo" | "left";

export interface ChangeRow {
  field_name: string;
  kind: "added" | "changed" | "removed";
  old_value: unknown;
  new_value: unknown;
}

export interface Signal {
  type: SignalType;
  headline?: { old: string; now: string };
  from?: { role: string | null; company: string; start: string | null; end: string | null };
  to?: { role: string | null; company: string; start: string | null };
}

const asWork = (v: unknown): WorkItem | null =>
  v && typeof v === "object" && "company" in (v as object) ? (v as WorkItem) : null;
const sameCompany = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// One refresh of one person can change several fields at once; this folds them into a single signal.
// Job changes win over headline changes (the headline change is kept alongside). Returns null when
// nothing in the batch is worth a feed card (bio edits, education, location tweaks).
export function classifyChanges(rows: ChangeRow[]): Signal | null {
  let headline: Signal["headline"];
  let started: WorkItem | null = null;
  let ended: WorkItem | null = null;
  for (const r of rows) {
    if (r.field_name === "headline" && r.kind === "changed" && typeof r.old_value === "string" && typeof r.new_value === "string") {
      headline = { old: r.old_value, now: r.new_value };
    }
    if (r.field_name === "experience") {
      const nw = asWork(r.new_value);
      const old = asWork(r.old_value);
      if (r.kind === "added" && nw && nw.end_date === null) started = started ?? nw;
      if (r.kind === "changed" && old && nw && old.end_date === null && nw.end_date !== null) ended = ended ?? nw;
    }
  }
  if (started) {
    const promo = ended && sameCompany(ended.company, started.company);
    return {
      type: promo ? "promo" : "job",
      headline,
      from: ended ? { role: ended.role, company: ended.company, start: ended.start_date, end: ended.end_date } : undefined,
      to: { role: started.role, company: started.company, start: started.start_date },
    };
  }
  if (ended) return { type: "left", headline, from: { role: ended.role, company: ended.company, start: ended.start_date, end: ended.end_date } };
  if (headline) return { type: "headline", headline };
  return null;
}

// Wording that suggests someone is between things or starting something new.
const NEW_VENTURE = /(building something new|\bstealth\b|exploring what'?s next|open to (new )?(opportunities|conversations|roles)|on a break|figuring out what'?s next)/i;
const FOUNDER_ROLE = /\b(co-?founder|founder)\b/i;

// "Might be starting something": left with no new role, just became a founder, or a headline change that
// reads like a new venture. A long-standing "Founder at X" headline on its own is not a signal.
export function isFounderSignal(s: Signal): boolean {
  if (s.type === "left") return true;
  if (s.to && (FOUNDER_ROLE.test(s.to.role ?? "") || NEW_VENTURE.test(s.to.company))) return true;
  const now = s.headline?.now ?? "";
  const before = s.headline?.old ?? "";
  return NEW_VENTURE.test(now) || (FOUNDER_ROLE.test(now) && !FOUNDER_ROLE.test(before));
}

// For people with no recent change: only the "between things / stealth" wording counts.
export function looksLikeFounder(headline: string | null | undefined): boolean {
  return NEW_VENTURE.test(headline ?? "");
}

export const SIGNAL_LABEL: Record<SignalType | "new", string> = {
  headline: "Headline change",
  job: "Job change",
  promo: "Promotion",
  left: "Left · not joined",
  new: "New connections",
};
