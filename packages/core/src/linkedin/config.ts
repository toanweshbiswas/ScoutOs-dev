import { z } from "zod";

// Served by GET /api/ext/config so decoration ids and GraphQL query hashes can be fixed
// server-side when LinkedIn rotates them, without shipping a new extension.
export const VoyagerConfig = z.object({
  base: z.string().url(), // https://www.linkedin.com in production; a dev mock locally
  requireSession: z.boolean(), // false only for the dev mock (no li_at cookie to check)
  // Dev only: the extension also uploads raw Voyager responses so parsers can be fixed against reality.
  capture: z.boolean().default(false),
  spacingMs: z.number().int().min(1000), // minimum gap between profile fetches
  sectionGapMs: z.number().int().min(0), // gap between the 4 calls of one profile
  jitterMs: z.number().int().min(0),
  profile: z.object({ decorationId: z.string() }),
  about: z.object({ queryId: z.string() }),
  components: z.object({ queryId: z.string() }),
  connections: z.object({ decorationId: z.string(), pageSize: z.number().int().min(10).max(80) }),
});
export type VoyagerConfig = z.infer<typeof VoyagerConfig>;

export const DEFAULT_VOYAGER: Omit<VoyagerConfig, "base" | "requireSession" | "capture"> = {
  // LinkedIn tripped its per-account throttle after ~10 profiles at 5 s apart (2026-10-19 capture).
  // About one profile a minute, with the 4 calls of a profile spread over several seconds.
  spacingMs: 45_000,
  sectionGapMs: 2_500,
  jitterMs: 30_000,
  profile: { decorationId: "com.linkedin.voyager.dash.deco.identity.profile.WebTopCardCore-22" },
  about: { queryId: "voyagerIdentityDashProfileCards.c78038c1bbcf9183f894d26cbd4f462a" },
  components: { queryId: "voyagerIdentityDashProfileComponents.6a0077957fe2a2a42dedad730cad5d65" },
  connections: { decorationId: "com.linkedin.voyager.dash.deco.web.mynetwork.ConnectionListWithProfile-16", pageSize: 40 },
};

export type Section = "profile" | "about" | "experience" | "education";

// Rest.li wants literal parens, colons and commas in `variables`, so the query is built by hand.
const tuple = (o: Record<string, string>) => `(${Object.entries(o).map(([k, v]) => `${k}:${v}`).join(",")})`;
const qs = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `${k}=${v}`).join("&");

export function voyagerPath(cfg: VoyagerConfig, section: Section, slug: string, profileUrn?: string): string {
  const urn = encodeURIComponent(profileUrn ?? "");
  switch (section) {
    case "profile":
      return `/voyager/api/identity/dash/profiles?${qs({
        q: "memberIdentity",
        memberIdentity: encodeURIComponent(slug),
        decorationId: cfg.profile.decorationId,
      })}`;
    case "about":
      return `/voyager/api/graphql?${qs({
        includeWebMetadata: "true",
        variables: tuple({ profileUrn: urn }),
        queryId: cfg.about.queryId,
      })}`;
    case "experience":
    case "education":
      return `/voyager/api/graphql?${qs({
        includeWebMetadata: "true",
        variables: tuple({ profileUrn: urn, sectionType: section, locale: "en_US" }),
        queryId: cfg.components.queryId,
      })}`;
  }
}

// Newest connections first, so a daily sync can stop as soon as it reaches people it already has.
export function connectionsPath(cfg: VoyagerConfig, start: number): string {
  return `/voyager/api/relationships/dash/connections?${qs({
    decorationId: cfg.connections.decorationId,
    count: String(cfg.connections.pageSize),
    q: "search",
    sortType: "RECENTLY_ADDED",
    start: String(start),
  })}`;
}

export const CONNECTIONS_SUMMARY_PATH = "/voyager/api/relationships/connectionsSummary";
export const ME_PATH = "/voyager/api/me";

export const VOYAGER_HEADERS = {
  accept: "application/vnd.linkedin.normalized+json+2.1",
  "x-restli-protocol-version": "2.0.0",
  "x-li-lang": "en_US",
} as const;
