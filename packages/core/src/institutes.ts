// Elite-institute detector. Reads a headline (and, where available, education school names) and returns the
// recognised institutes. Used for the "Elite alumni" group and to decide whether we still need to fetch the
// education section (if the headline already names an institute, we don't). Pure and dependency-free.
//
// Matching is deliberately conservative: distinctive names/abbreviations with word boundaries, so an institute
// token inside an ordinary word or company name doesn't false-trigger. The list is a curated starting set —
// edit INSTITUTES to add or remove schools.

export interface InstituteMatch {
  name: string; // canonical label shown in the UI, e.g. "IIT", "Harvard"
}

// Each entry: a canonical label and the patterns that identify it. Patterns are matched case-insensitively
// against the text with word boundaries already baked in.
type Entry = { name: string; patterns: RegExp[] };

// Helper: whole-token match (word boundaries), CASE-SENSITIVE. Institute abbreviations are written in capitals
// (IIT, NIT, BITS, IIM…), so matching case-sensitively avoids false hits on ordinary words ("best bits",
// "Nitro", "a nit"). Full institute names below use their own case-insensitive patterns.
const tok = (s: string) => new RegExp(`(^|[^\\p{L}\\p{N}])${s}([^\\p{L}\\p{N}]|$)`, "u");

const INSTITUTES: Entry[] = [
  // ── India · engineering/science ──
  { name: "IIT", patterns: [tok("IIT-?[A-Z]{0,3}"), tok("IITs?"), /indian institute of technology/i] },
  { name: "NIT", patterns: [tok("NIT-?[A-Z]{0,3}"), tok("NITs?"), /national institute of technology/i] },
  { name: "IIIT", patterns: [tok("IIIT-?[A-Z]{0,3}"), /international institute of information technology/i] },
  { name: "BITS Pilani", patterns: [tok("BITS"), /birla institute of technology/i] },
  { name: "IISc", patterns: [tok("IISc"), /indian institute of science/i] },
  // ── India · management (govt) ──
  { name: "IIM", patterns: [tok("IIM-?[A-Z]{0,3}"), tok("IIMs?"), /indian institute of management/i] },
  { name: "FMS Delhi", patterns: [/\bFMS Delhi\b/i, /faculty of management studies/i] },
  { name: "JBIMS", patterns: [tok("JBIMS"), /jamnalal bajaj/i] },
  // ── India · management (private) ──
  { name: "ISB", patterns: [tok("ISB"), /indian school of business/i] },
  { name: "XLRI", patterns: [tok("XLRI"), /xavier (school of management|labour relations)/i] },
  { name: "SPJIMR", patterns: [tok("SPJIMR"), /s\.?p\.? jain institute of management/i] },
  { name: "MDI Gurgaon", patterns: [/\bMDI Gurgaon\b/i, /management development institute/i] },
  { name: "IMT Ghaziabad", patterns: [/\bIMT Ghaziabad\b/i, /institute of management technology/i] },
  { name: "NMIMS", patterns: [tok("NMIMS"), /narsee monjee/i] },
  { name: "Great Lakes", patterns: [/great lakes institute of management/i] },
  { name: "SIBM", patterns: [tok("SIBM"), /symbiosis institute of business/i] },
  { name: "IMI Delhi", patterns: [/\bIMI Delhi\b/i, /international management institute/i] },
  { name: "TAPMI", patterns: [tok("TAPMI"), /manipal institute of management/i] },
  // ── UK · Russell Group ──
  { name: "Oxford", patterns: [/university of oxford/i, /\boxford university\b/i] },
  { name: "Cambridge", patterns: [/university of cambridge/i, /\bcambridge university\b/i] },
  { name: "Imperial College London", patterns: [/imperial college/i] },
  { name: "LSE", patterns: [tok("LSE"), /london school of economics/i] },
  { name: "UCL", patterns: [tok("UCL"), /university college london/i] },
  { name: "University of Edinburgh", patterns: [/university of edinburgh/i] },
  { name: "King's College London", patterns: [/king'?s college london/i] },
  { name: "University of Manchester", patterns: [/university of manchester/i] },
  { name: "University of Bristol", patterns: [/university of bristol/i] },
  { name: "University of Warwick", patterns: [/university of warwick/i, /warwick business school/i] },
  { name: "University of Glasgow", patterns: [/university of glasgow/i] },
  { name: "Durham University", patterns: [/durham university/i] },
  { name: "University of Leeds", patterns: [/university of leeds/i] },
  { name: "University of Sheffield", patterns: [/university of sheffield/i] },
  { name: "University of Southampton", patterns: [/university of southampton/i] },
  { name: "University of Nottingham", patterns: [/university of nottingham/i] },
  { name: "University of Birmingham", patterns: [/university of birmingham/i] },
  { name: "Newcastle University", patterns: [/newcastle university/i] },
  { name: "Cardiff University", patterns: [/cardiff university/i] },
  { name: "University of Exeter", patterns: [/university of exeter/i] },
  { name: "University of York", patterns: [/university of york/i] },
  { name: "Queen Mary University of London", patterns: [/queen mary university/i] },
  { name: "Queen's University Belfast", patterns: [/queen'?s university belfast/i] },
  { name: "University of Liverpool", patterns: [/university of liverpool/i] },
  // ── Global · business ──
  { name: "Harvard Business School", patterns: [tok("HBS"), /harvard business school/i] },
  { name: "Stanford GSB", patterns: [/stanford (graduate school of business|gsb)/i] },
  { name: "Wharton", patterns: [/\bwharton\b/i] },
  { name: "Chicago Booth", patterns: [/booth school of business/i, /\bchicago booth\b/i] },
  { name: "Kellogg", patterns: [/kellogg school of management/i, /\bkellogg\b/i] },
  { name: "Columbia Business School", patterns: [/columbia business school/i] },
  { name: "MIT Sloan", patterns: [/mit sloan/i, /sloan school of management/i] },
  { name: "Berkeley Haas", patterns: [/haas school of business/i, /berkeley haas/i] },
  { name: "Tuck (Dartmouth)", patterns: [/tuck school of business/i] },
  { name: "Yale SOM", patterns: [/yale school of management/i, /yale som/i] },
  { name: "INSEAD", patterns: [tok("INSEAD")] },
  { name: "London Business School", patterns: [/london business school/i, tok("LBS")] },
  { name: "HEC Paris", patterns: [/\bHEC Paris\b/i] },
  { name: "IESE", patterns: [tok("IESE")] },
  { name: "IMD", patterns: [/\bIMD Business School\b/i, /\bIMD Lausanne\b/i] },
  // ── Global · general ──
  { name: "Stanford", patterns: [/stanford university/i, /\bstanford\b/i] },
  { name: "MIT", patterns: [/massachusetts institute of technology/i, /\bMIT Sloan\b/i, tok("MIT")] },
  { name: "Harvard", patterns: [/harvard university/i, /\bharvard\b/i] },
  { name: "Yale", patterns: [/yale university/i] },
  { name: "Princeton", patterns: [/princeton university/i] },
  { name: "UC Berkeley", patterns: [/uc berkeley/i, /university of california, berkeley/i] },
  { name: "Carnegie Mellon", patterns: [/carnegie mellon/i, tok("CMU")] },
  { name: "Caltech", patterns: [/\bcaltech\b/i, /california institute of technology/i] },
];

// Returns the canonical labels of every elite institute named in the given texts (headline, and education
// school names when available). De-duplicated, in the order listed above.
export function detectInstitutes(...texts: (string | null | undefined)[]): string[] {
  const hay = texts.filter(Boolean).join(" • ");
  if (!hay.trim()) return [];
  const out: string[] = [];
  for (const e of INSTITUTES) {
    if (e.patterns.some((p) => p.test(hay))) out.push(e.name);
  }
  return out;
}

// True if any elite institute is named. Used to skip the education fetch when the headline already shows one.
export function hasEliteInstitute(...texts: (string | null | undefined)[]): boolean {
  return detectInstitutes(...texts).length > 0;
}
