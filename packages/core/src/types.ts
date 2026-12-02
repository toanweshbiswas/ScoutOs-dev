import { z } from "zod";

// "2020-01" or "2020"; LinkedIn shows month precision at best.
export const PartialDate = z.string().regex(/^\d{4}(-\d{2})?$/);

export const WorkItem = z.object({
  company: z.string().min(1),
  role: z.string().nullable(),
  start_date: PartialDate.nullable(),
  end_date: PartialDate.nullable(), // null = current
  description: z.string().nullable(),
});
export type WorkItem = z.infer<typeof WorkItem>;

export const EducationItem = z.object({
  school: z.string().min(1),
  degree: z.string().nullable(),
  start_date: PartialDate.nullable(),
  end_date: PartialDate.nullable(),
  description: z.string().nullable(),
});
export type EducationItem = z.infer<typeof EducationItem>;

// What the extension sends after one profile refresh. Same fields as Mesh's importLinkedInProfile payload.
export const LinkedInProfile = z.object({
  username: z.string().min(1),
  member_id: z.string().regex(/^\d+$/).nullable(),
  profile_urn: z.string().nullable(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  headline: z.string().nullable(),
  avatar_url: z.string().url().nullable(),
  location: z.string().nullable(),
  country: z.string().nullable(),
  // The About/bio section is no longer fetched; older clients (<=0.1.5) may still send it, so it's optional.
  bio: z.string().nullable().optional(),
  experience: z.array(WorkItem),
  education: z.array(EducationItem),
  // Absent when the experience section didn't load (or from older clients): keep what was there.
  skills: z.array(z.string().min(1).max(80)).max(100).optional(),
  // `about` is optional: newer clients don't fetch it, older ones still report it.
  partial_sections: z.object({ experience: z.boolean(), education: z.boolean(), about: z.boolean().optional() }),
  // A light re-check: only the top card and experience were asked for. Education is marked partial so the
  // stored value is kept, and that alone doesn't make the profile incomplete.
  light: z.boolean().optional(),
});
export type LinkedInProfile = z.infer<typeof LinkedInProfile>;

export const SOURCES = ["manual", "linkedin_ext", "pdl", "linkedin_csv", "gravatar"] as const;
export type Source = (typeof SOURCES)[number];

// Higher wins. Manual edits live in overrides and always beat every source.
export const SOURCE_PRIORITY: Record<Source, number> = {
  manual: 100,
  linkedin_ext: 90,
  pdl: 50,
  linkedin_csv: 40,
  gravatar: 10,
};

export const SCALAR_FIELDS = ["first_name", "last_name", "headline", "location", "country", "bio", "avatar_url"] as const;
export const LIST_FIELDS = ["experience", "education"] as const;
export type ScalarField = (typeof SCALAR_FIELDS)[number];
export type ListField = (typeof LIST_FIELDS)[number];
export type FieldName = ScalarField | ListField;

export type JobFailReason = "logged_out" | "rate_limited" | "not_found" | "error";

// One person from the user's LinkedIn connections list (Mesh: linkedin.LinkedInConnectionRecord).
export const ConnectionRecord = z.object({
  username: z.string().min(1),
  member_id: z.string().regex(/^\d+$/).nullable(),
  profile_urn: z.string().nullable(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  headline: z.string().nullable(),
  avatar_url: z.string().url().nullable(),
  connected_at: z.string().datetime().nullable(),
});
export type ConnectionRecord = z.infer<typeof ConnectionRecord>;

export const ConnectionsPage = z.object({
  start: z.number().int().min(0),
  total: z.number().int().min(0).nullable(), // from connectionsSummary, sent with the first page
  records: z.array(ConnectionRecord).max(100),
  last_page: z.boolean(), // LinkedIn returned fewer than a full page
});
export type ConnectionsPage = z.infer<typeof ConnectionsPage>;
