import type { ConnectionRecord, EducationItem, WorkItem } from "../types.ts";
import { memberIdFromUrn } from "./handle.ts";

// Voyager "normalized" JSON: { data: {...}, included: [{ $type, entityUrn, ... }] }.
// Objects point at each other with "*key": "urn:..." (or arrays of urns). Parsers here walk that graph
// tolerantly: LinkedIn changes shapes often, so missing pieces become nulls, never crashes.

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

export class VoyagerParseError extends Error {
  name = "VoyagerParseError";
}

class Graph {
  private byUrn = new Map<string, Obj>();
  constructor(root: unknown) {
    const inc = isObj(root) && Array.isArray(root.included) ? root.included : [];
    for (const e of inc) if (isObj(e) && typeof e.entityUrn === "string") this.byUrn.set(e.entityUrn, e);
  }
  get(urn: unknown): Obj | undefined {
    return typeof urn === "string" ? this.byUrn.get(urn) : undefined;
  }
  entities(): Obj[] {
    return [...this.byUrn.values()];
  }
  // Follows "*key" references. Returns the value with refs resolved one level.
  field(o: Obj, key: string): unknown {
    if (key in o) return o[key];
    const ref = o[`*${key}`];
    if (Array.isArray(ref)) return ref.map((u) => this.get(u)).filter(Boolean);
    return this.get(ref);
  }
}

const text = (v: unknown): string | null => {
  if (!isObj(v)) return str(v);
  if (isObj(v.text)) return str(v.text.text);
  return str(v.text);
};

// ───────────── profile (identity/dash/profiles, WebTopCardCore decoration) ─────────────

export interface TopCard {
  username: string;
  profile_urn: string | null;
  member_id: string | null;
  first_name: string | null;
  last_name: string | null;
  headline: string | null;
  location: string | null;
  country: string | null;
  avatar_url: string | null;
}

const isProfileType = (o: Obj) => typeof o.$type === "string" && /identity\.profile\.Profile$/.test(o.$type);

export function parseTopCard(body: unknown, slug: string): TopCard {
  const g = new Graph(body);
  const candidates = g.entities().filter(isProfileType);
  const wanted = slug.toLowerCase();
  const p =
    candidates.find((c) => str(c.publicIdentifier)?.toLowerCase() === wanted) ??
    candidates.find((c) => str(c.firstName) !== null);
  if (!p) throw new VoyagerParseError("profile entity not found");

  const geo = isObj(p.geoLocation) ? g.field(p.geoLocation, "geo") : undefined;
  const location =
    (isObj(geo) ? str(geo.defaultLocalizedName) : null) ?? str(p.locationName) ?? str(p.geoLocationName);
  const country = isObj(p.location) ? str(p.location.countryCode) : null;

  return {
    username: str(p.publicIdentifier)?.toLowerCase() ?? wanted,
    profile_urn: str(p.entityUrn),
    member_id: memberIdFromUrn(str(p.objectUrn)),
    first_name: str(p.firstName),
    last_name: str(p.lastName),
    headline: str(p.headline),
    location,
    country: country ? country.toUpperCase() : null,
    avatar_url: pickAvatar(p.profilePicture),
  };
}

// profilePicture.displayImageReference(.vectorImage | ResolutionResult.vectorImage) -> the smallest artifact at
// least AVATAR_MIN_PX wide (sharp at the app's largest avatar on a Retina screen), else the largest there is.
// LinkedIn's 800px originals are ~15x the bytes for no visible gain.
const AVATAR_MIN_PX = 200;
function pickAvatar(pic: unknown): string | null {
  if (!isObj(pic)) return null;
  const ref = (isObj(pic.displayImageReference) && pic.displayImageReference) ||
    (isObj(pic.displayImageReferenceResolutionResult) && pic.displayImageReferenceResolutionResult);
  const vi = isObj(ref) && isObj(ref.vectorImage) ? ref.vectorImage : null;
  if (!vi || typeof vi.rootUrl !== "string" || !Array.isArray(vi.artifacts)) return null;
  const sized = vi.artifacts
    .filter(isObj)
    .filter((a) => typeof a.fileIdentifyingUrlPathSegment === "string")
    .sort((a, b) => Number(a.width ?? 0) - Number(b.width ?? 0));
  const best = sized.find((a) => Number(a.width ?? 0) >= AVATAR_MIN_PX) ?? sized[sized.length - 1];
  if (!best) return null;
  const url = vi.rootUrl + String(best.fileIdentifyingUrlPathSegment);
  return /^https:\/\//.test(url) ? url : null;
}

// ───────────── profile components (experience / education) ─────────────

interface Entry {
  title: string | null;
  subtitle: string | null;
  caption: string | null;
  description: string | null;
  children: Entry[];
}

// Walks from `data` in document order, resolving refs, and collects top-level entityComponents.
// An entityComponent's nested entityComponents (grouped roles at one company) become its children.
function collectEntries(g: Graph, start: unknown): Entry[] {
  const seen = new Set<unknown>();
  const out: Entry[] = [];

  const visit = (v: unknown, sink: Entry[]) => {
    if (Array.isArray(v)) {
      for (const x of v) visit(x, sink);
      return;
    }
    if (typeof v === "string" && v.startsWith("urn:li:")) {
      const e = g.get(v);
      if (e && !seen.has(e)) visit(e, sink);
      return;
    }
    if (!isObj(v) || seen.has(v)) return;
    seen.add(v);
    if (isObj(v.entityComponent)) {
      sink.push(toEntry(v.entityComponent));
      return;
    }
    for (const [k, x] of Object.entries(v)) {
      if (k === "included") continue;
      visit(x, sink);
    }
  };

  const toEntry = (ec: Obj): Entry => {
    const children: Entry[] = [];
    let description: string | null = null;
    // Description is a textComponent inside subComponents; grouped roles are nested entityComponents.
    const walkSub = (v: unknown) => {
      if (Array.isArray(v)) return v.forEach(walkSub);
      if (typeof v === "string" && v.startsWith("urn:li:")) {
        const e = g.get(v);
        if (e && !seen.has(e)) {
          seen.add(e);
          walkSub(e);
        }
        return;
      }
      if (!isObj(v)) return;
      if (isObj(v.entityComponent)) {
        children.push(toEntry(v.entityComponent));
        return;
      }
      if (isObj(v.textComponent) && description === null) {
        // Roles also carry a "Skills: A · B" line in the same kind of component; that isn't a description.
        const t = text(v.textComponent.text ?? v.textComponent);
        if (t && !/^skills:/i.test(t)) description = t;
      }
      for (const x of Object.values(v)) walkSub(x);
    };
    walkSub(ec.subComponents);
    return {
      title: text(ec.titleV2) ?? text(ec.title),
      subtitle: text(ec.subtitle),
      caption: text(ec.caption),
      description,
      children,
    };
  };

  visit(isObj(start) ? start.data : start, out);
  return out;
}

const MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

function parsePoint(s: string | undefined): string | null {
  const t = s?.trim().toLowerCase();
  if (!t || t === "present") return null;
  const m = /^(?:([a-z]{3})[a-z]*\.?\s+)?(\d{4})$/.exec(t);
  if (!m) return null;
  const mm = m[1] ? MONTHS[m[1]] : undefined;
  return mm ? `${m[2]}-${mm}` : m[2];
}

// "Jan 2020 - Present · 4 yrs 2 mos" | "2012 – 2016" | "Mar 2019"
export function parseDateRange(caption: string | null): { start: string | null; end: string | null } {
  if (!caption) return { start: null, end: null };
  const range = caption.split("·")[0];
  const [a, b] = range.split(/\s[-–—]\s/);
  const start = parsePoint(a);
  if (b === undefined) return { start, end: start };
  return { start, end: parsePoint(b) };
}

const beforeDot = (s: string | null) => (s ? s.split("·")[0].trim() || null : null);

export function parseExperience(body: unknown): WorkItem[] {
  const g = new Graph(body);
  const items: WorkItem[] = [];
  for (const e of collectEntries(g, body)) {
    if (e.children.length > 0) {
      // Grouped: title is the company, each child is a role there.
      const company = e.title;
      if (!company) continue;
      for (const c of e.children) {
        const d = parseDateRange(c.caption);
        items.push({ company, role: c.title, start_date: d.start, end_date: d.end, description: c.description });
      }
    } else {
      const company = beforeDot(e.subtitle);
      if (!company) continue;
      const d = parseDateRange(e.caption);
      items.push({ company, role: e.title, start_date: d.start, end_date: d.end, description: e.description });
    }
  }
  return items;
}

// The "Skills: A · B · C" lines LinkedIn puts under each role, merged into one list (most-mentioned first).
export function parseSkills(body: unknown): string[] {
  const counts = new Map<string, { name: string; n: number }>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (typeof v === "string") {
      const m = /^skills:\s*(.+)$/is.exec(v.trim());
      if (!m) return;
      for (const raw of m[1].split(/\s*[·•|,]\s*/)) {
        const name = raw.trim();
        if (!name || name.length > 60 || /^\+\d+/.test(name)) continue;
        const k = name.toLowerCase();
        const c = counts.get(k);
        if (c) c.n++;
        else counts.set(k, { name, n: 1 });
      }
      return;
    }
    if (isObj(v)) for (const x of Object.values(v)) walk(x);
  };
  walk(body);
  return [...counts.values()].sort((a, b) => b.n - a.n).map((c) => c.name).slice(0, 60);
}

export function parseEducation(body: unknown): EducationItem[] {
  const g = new Graph(body);
  return collectEntries(g, body)
    .filter((e) => e.title)
    .map((e) => {
      const d = parseDateRange(e.caption);
      return { school: e.title!, degree: e.subtitle, start_date: d.start, end_date: d.end, description: e.description };
    });
}

// About lives in the profile-cards response, in the card whose urn names the ABOUT section.
export function parseAbout(body: unknown): string | null {
  const g = new Graph(body);
  for (const e of g.entities()) {
    if (typeof e.entityUrn !== "string" || !/ABOUT/.test(e.entityUrn)) continue;
    let found: string | null = null;
    const walk = (v: unknown, depth: number) => {
      if (found || depth > 12) return;
      if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
      if (typeof v === "string" && v.startsWith("urn:li:") && v !== e.entityUrn) return walk(g.get(v), depth + 1);
      if (!isObj(v)) return;
      if (isObj(v.textComponent)) found = text(v.textComponent.text ?? v.textComponent);
      for (const x of Object.values(v)) walk(x, depth + 1);
    };
    walk(e, 0);
    if (found) return found;
  }
  return null;
}

// ───────────── connections (relationships/dash/connections, ConnectionListWithProfile) ─────────────

const isConnectionType = (o: Obj) => typeof o.$type === "string" && /relationships\.Connection$/.test(o.$type);

function profileToRecord(p: Obj, connectedAt: unknown): ConnectionRecord | null {
  const username = str(p.publicIdentifier)?.toLowerCase();
  if (!username) return null; // private/out-of-network members have no public handle
  const ms = typeof connectedAt === "number" ? connectedAt : null;
  return {
    username,
    member_id: memberIdFromUrn(str(p.objectUrn)),
    profile_urn: str(p.entityUrn),
    first_name: str(p.firstName),
    last_name: str(p.lastName),
    headline: str(p.headline),
    avatar_url: pickAvatar(p.profilePicture),
    connected_at: ms ? new Date(ms).toISOString() : null,
  };
}

// Connections come as Connection entities pointing at Profile entities. Order follows the response
// (newest first). If LinkedIn ever inlines the profile instead, that works too.
export function parseConnections(body: unknown): ConnectionRecord[] {
  const g = new Graph(body);
  const out: ConnectionRecord[] = [];
  const seen = new Set<string>();
  const data = isObj(body) && isObj(body.data) ? body.data : {};
  const order = Array.isArray(data["*elements"]) ? (data["*elements"] as unknown[]) : [];
  const conns = order.length ? order.map((u) => g.get(u)).filter((e): e is Obj => !!e) : g.entities().filter(isConnectionType);
  for (const c of conns) {
    const ref = c.connectedMemberResolutionResult ?? c["*connectedMemberResolutionResult"] ?? c.connectedMember;
    const prof = isObj(ref) ? ref : g.get(ref);
    if (!prof) continue;
    const r = profileToRecord(prof, c.createdAt);
    if (r && !seen.has(r.username)) {
      seen.add(r.username);
      out.push(r);
    }
  }
  return out;
}

// connectionsSummary -> total number of connections, wherever LinkedIn puts it.
export function parseConnectionsTotal(body: unknown): number | null {
  let found: number | null = null;
  const walk = (v: unknown, depth: number) => {
    if (found !== null || depth > 6) return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    if (!isObj(v)) return;
    if (typeof v.numConnections === "number") {
      found = v.numConnections;
      return;
    }
    for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(body, 0);
  return found;
}

// ───────────── who is signed in (/voyager/api/me) ─────────────

export interface Me {
  memberId: string | null;
  slug: string;
  name: string | null;
}

// The signed-in member: a mini-profile with publicIdentifier, plus plainId (the numeric member id).
export function parseMe(body: unknown): Me | null {
  const g = new Graph(body);
  const data = isObj(body) && isObj(body.data) ? body.data : isObj(body) ? body : {};
  const linked = g.field(data, "miniProfile");
  const candidates = [linked, ...g.entities()].filter(isObj);
  const p = candidates.find((o) => str(o.publicIdentifier) && (str(o.firstName) || str(o.lastName)));
  if (!p) return null;
  const plain = typeof data.plainId === "number" ? String(data.plainId) : null;
  return {
    memberId: plain ?? memberIdFromUrn(str(p.objectUrn)),
    slug: str(p.publicIdentifier)!.toLowerCase(),
    name: [str(p.firstName), str(p.lastName)].filter(Boolean).join(" ") || null,
  };
}
