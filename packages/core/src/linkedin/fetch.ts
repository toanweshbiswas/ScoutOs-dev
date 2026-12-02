import type { ConnectionsPage, JobFailReason, LinkedInProfile } from "../types.ts";
import { CONNECTIONS_SUMMARY_PATH, ME_PATH, connectionsPath, voyagerPath, type Section, type VoyagerConfig } from "./config.ts";
import { parseConnections, parseConnectionsTotal, parseEducation, parseExperience, parseSkills, parseTopCard } from "./parse.ts";

export interface VoyagerResponse {
  status: number;
  body: unknown; // parsed JSON when 2xx, else undefined
}
export type VoyagerFetcher = (path: string) => Promise<VoyagerResponse>;

export type ProfileFetchResult =
  | { kind: "completed"; profile: LinkedInProfile; partial: boolean }
  | { kind: "failed"; reason: JobFailReason; detail: string };

class Abort extends Error {
  reason: JobFailReason;
  constructor(reason: JobFailReason, detail: string) {
    super(detail);
    this.reason = reason;
  }
}

// LinkedIn answers some failures with HTTP 200 and a GraphQL "errors" list (data null). The one that
// matters is its per-account throttle: "Fuse limit was reached. Dropping … section". That is a rate limit,
// not an empty section, so it must stop the queue and never be saved as "no experience".
function graphQLErrors(body: unknown): { message: string; status?: number }[] {
  const b = body as { errors?: unknown; data?: { errors?: unknown } } | undefined;
  const errs = b?.errors ?? b?.data?.errors;
  if (!Array.isArray(errs)) return [];
  return errs.map((e) => ({
    message: typeof e?.message === "string" ? e.message : "",
    status: typeof e?.extensions?.status === "number" ? e.extensions.status : undefined,
  }));
}

async function call(fetcher: VoyagerFetcher, path: string, section: Section | "connections"): Promise<unknown> {
  const r = await fetcher(path);
  if (r.status === 401) throw new Abort("logged_out", `LinkedIn answered 401 on ${section}`);
  // 403 with a live session is LinkedIn refusing, usually after too many requests. Back off; don't log out.
  if (r.status === 403 || r.status === 429 || r.status === 999) throw new Abort("rate_limited", `LinkedIn answered ${r.status} on ${section}`);
  if (r.status === 404 && section === "profile") throw new Abort("not_found", "no LinkedIn profile for this handle");
  if (r.status < 200 || r.status >= 300) throw new Error(`${section}: HTTP ${r.status}`);
  const errors = graphQLErrors(r.body);
  if (errors.some((e) => /fuse limit/i.test(e.message) || e.status === 429)) {
    throw new Abort("rate_limited", `LinkedIn throttled ${section}: ${errors[0].message.slice(0, 120)}`);
  }
  if (errors.length) throw new Error(`${section}: ${errors[0].message.slice(0, 160) || "GraphQL error"}`);
  return r.body;
}

// A 403 on someone's profile can mean "LinkedIn is refusing you right now" or "you can't view this one
// person" (private, out of network, wrong handle). One cheap check of your own session tells them apart,
// so a single unviewable profile doesn't pause the whole queue.
async function profileCall(fetcher: VoyagerFetcher, cfg: VoyagerConfig, slug: string): Promise<unknown> {
  try {
    return await call(fetcher, voyagerPath(cfg, "profile", slug), "profile");
  } catch (e) {
    if (!(e instanceof Abort) || !/answered 403/.test(e.message)) throw e;
    const probe = await fetcher(ME_PATH);
    if (probe.status >= 200 && probe.status < 300) throw new Abort("not_found", "LinkedIn won't show this profile to your account (403)");
    throw e;
  }
}

// One profile = 4 calls, one after another with a small gap. The top card is required; the other three
// sections degrade to "partial" on parse or HTTP errors, except auth and rate-limit errors which abort.
//
// A light re-check (opts.light) is 2 calls: the top card and experience, which carry everything the feed's
// signals are built from (headline, jobs). About and education are not asked for and are reported as
// partial, so what's stored is kept.
export async function fetchProfile(
  fetcher: VoyagerFetcher,
  cfg: VoyagerConfig,
  slug: string,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  opts: { light?: boolean } = {},
): Promise<ProfileFetchResult> {
  try {
    const top = parseTopCard(await profileCall(fetcher, cfg, slug), slug);
    const urn = top.profile_urn ?? undefined;

    const section = async <T>(name: Section, parse: (b: unknown) => T): Promise<T | undefined> => {
      if (!urn) return undefined;
      await sleep(cfg.sectionGapMs);
      try {
        return parse(await call(fetcher, voyagerPath(cfg, name, top.username, urn), name));
      } catch (e) {
        if (e instanceof Abort) throw e;
        return undefined;
      }
    };

    const light = opts.light === true;
    // The About/bio section is no longer fetched: it cost a request per profile and isn't used for signals.
    // Skills ride along in the experience response, so they cost no extra request.
    const exp = await section("experience", (b) => ({ items: parseExperience(b), skills: parseSkills(b) }));
    const experience = exp?.items;
    const education = light ? undefined : await section("education", parseEducation);

    // partial_sections no longer includes `about`; experience (+ education on a full fetch) is all that can fail.
    const partial_sections = { experience: experience === undefined, education: education === undefined };
    return {
      kind: "completed",
      // On a light re-check only experience can fail; the skipped education section doesn't count.
      partial: light ? partial_sections.experience : Object.values(partial_sections).some(Boolean),
      profile: {
        ...top,
        experience: experience ?? [],
        ...(exp ? { skills: exp.skills } : {}),
        education: education ?? [],
        partial_sections,
        ...(light ? { light: true } : {}),
      },
    };
  } catch (e) {
    if (e instanceof Abort) return { kind: "failed", reason: e.reason, detail: e.message };
    return { kind: "failed", reason: "error", detail: e instanceof Error ? e.message : String(e) };
  }
}

export type ConnectionsFetchResult =
  | { kind: "page"; page: ConnectionsPage }
  | { kind: "failed"; reason: JobFailReason; detail: string };

// One page of the user's own connections. The first page also asks for the total, for progress.
// "last_page" is judged from how many elements LinkedIn sent, not how many parsed, because members
// without a public handle are skipped.
export async function fetchConnectionsPage(
  fetcher: VoyagerFetcher,
  cfg: VoyagerConfig,
  start: number,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<ConnectionsFetchResult> {
  try {
    let total: number | null = null;
    if (start === 0) {
      try {
        total = parseConnectionsTotal(await call(fetcher, CONNECTIONS_SUMMARY_PATH, "connections"));
      } catch (e) {
        if (e instanceof Abort) throw e; // a missing count is fine; auth and rate limits are not
      }
      await sleep(cfg.sectionGapMs);
    }
    const body = await call(fetcher, connectionsPath(cfg, start), "connections");
    const raw = isRecord(body) && isRecord(body.data) && Array.isArray(body.data["*elements"]) ? body.data["*elements"].length : null;
    const records = parseConnections(body);
    const sent = raw ?? records.length;
    return { kind: "page", page: { start, total, records, last_page: sent < cfg.connections.pageSize } };
  } catch (e) {
    if (e instanceof Abort) return { kind: "failed", reason: e.reason, detail: e.message };
    return { kind: "failed", reason: "error", detail: e instanceof Error ? e.message : String(e) };
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
