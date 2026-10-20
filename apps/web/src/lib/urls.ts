// Builds "/path?keep=…&sel=<id>" for row previews, keeping the page's other query params.
export function withSel(path: string, params: Record<string, string | undefined>, sel: string): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v && k !== "sel") q.set(k, v);
  q.set("sel", sel);
  return `${path}?${q.toString()}`;
}
