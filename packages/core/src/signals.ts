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

// Explicit founder / co-founder role. SINGULAR only: a person's own role reads "Founder" / "Co-Founder",
// whereas plural "founders" almost always names other people they serve ("building alongside founders",
// "backing founders", "helping founders") — matching it tags investors, chiefs of staff, and coaches.
// The negative lookahead also rules out "Founder's Office" (a staff role in a founder's team).
const FOUNDER_ROLE = /\b(co[- ]?founder|founder)\b(?!['’]?s? office)/i;

// Building their own venture (said of themselves). Kept narrow: "building the future / the next …" is
// marketing wording investors and operators use too, so it is deliberately excluded.
const BUILDING = /(building something new|working on something new)/i;

// Working AT a stealth company (an employee: "Engineer at Stealth Startup"), as opposed to building one.
const AT_STEALTH = /\bat stealth\b/i;

// "Between things / open to work" — a job seeker, NOT a founder. Kept separate so the founder radar
// never picks these up, but "what's next" detection (betweenRoles) still does.
const BETWEEN = /(exploring what'?s next|open to (?:new )?(?:opportunities|conversations|roles|work)|on a break|figuring out what'?s next)/i;

// Does this text (a headline, role, or company) say the person is a founder / building their own thing?
// Stealth counts only when it describes them ("Building in Stealth", "Stealth"), not "… at Stealth Startup".
function textSaysFounder(text: string | null | undefined): boolean {
  const t = text ?? "";
  if (!t) return false;
  if (FOUNDER_ROLE.test(t)) return true;
  if (BUILDING.test(t)) return true;
  if (/\bstealth\b/i.test(t) && !AT_STEALTH.test(t)) return true;
  return false;
}

// A founder signal: started a role that says founder/building, or a headline that newly reads like a
// founder (and didn't before). Leaving a job, "open to work", or being an employee at a stealth startup
// are NOT founder signals — only founders and co-founders belong on the Founder watch radar.
export function isFounderSignal(s: Signal): boolean {
  if (s.to && textSaysFounder(s.to.role)) return true;
  const now = s.headline?.now ?? "";
  const before = s.headline?.old ?? "";
  return textSaysFounder(now) && !textSaysFounder(before);
}

// For people with no recent change: are they a founder / clearly building something of their own?
export function looksLikeFounder(headline: string | null | undefined): boolean {
  return textSaysFounder(headline);
}

// Says they're a founder, building something, or between things: then they're not "between roles" (see below).
export function headlineSaysNext(headline: string | null | undefined): boolean {
  return textSaysFounder(headline) || BETWEEN.test(headline ?? "");
}

export interface BetweenRoles {
  company: string;
  role: string | null;
  end: string | null; // when their last role ended, as on the profile ("2026-08")
  onBreak: boolean; // a career break or sabbatical is listed as current
}

// LinkedIn's "Career Break" entries (and roles called a sabbatical or a layoff) aren't jobs.
const isBreak = (w: WorkItem) => /^career break$/i.test(w.company.trim()) || /\b(sabbatical|career break|laid off)\b/i.test(w.role ?? "");

// Between roles: on a fully fetched profile every job listed has ended (a career break doesn't count as one),
// nothing new has started, and the headline doesn't mention stealth, a new venture, being a founder or being open
// to roles. Returns the job they left most recently, or null. Catches people who left before we started watching
// them, which a re-check's "left" signal can't.
export function betweenRoles(work: WorkItem[] | null | undefined, headline: string | null | undefined): BetweenRoles | null {
  const jobs = (work ?? []).filter((w) => !isBreak(w));
  if (!jobs.length || jobs.some((w) => w.end_date === null) || headlineSaysNext(headline)) return null;
  const last = [...jobs].sort((a, b) => (b.end_date ?? "").localeCompare(a.end_date ?? ""))[0];
  return { company: last.company, role: last.role, end: last.end_date, onBreak: (work ?? []).some((w) => isBreak(w) && w.end_date === null) };
}

export const SIGNAL_LABEL: Record<SignalType | "new", string> = {
  headline: "Headline change",
  job: "Job change",
  promo: "Promotion",
  left: "Left · not joined",
  new: "New connections",
};
