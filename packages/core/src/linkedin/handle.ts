// Accepts "https://www.linkedin.com/in/jane-doe-12ab/", "linkedin.com/in/jane-doe-12ab?x=1" or "jane-doe-12ab".
// Returns the lowercased, URL-decoded public identifier, or undefined.
const IN_URL = /linkedin\.com\/in\/([^/?#]+)/i;
const BARE = /^[A-Za-z0-9\-_%]{3,100}$/;

export function linkedInSlug(input: string | null | undefined): string | undefined {
  const s = input?.trim();
  if (!s) return;
  let raw: string | undefined;
  if (/linkedin\.com\//i.test(s)) raw = IN_URL.exec(s)?.[1];
  else if (BARE.test(s)) raw = s;
  if (!raw) return;
  try {
    raw = decodeURIComponent(raw);
  } catch {
    return;
  }
  return raw.toLowerCase();
}

export const linkedInUrl = (slug: string) => `https://www.linkedin.com/in/${encodeURIComponent(slug)}/`;

// urn:li:member:12345 -> "12345"
export function memberIdFromUrn(urn: string | null | undefined): string | null {
  return /^urn:li:member:(\d+)$/.exec(urn ?? "")?.[1] ?? null;
}
