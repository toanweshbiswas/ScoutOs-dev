import type { DiffPart, Signal, Source } from "@mesh/core";
import { diffWords, SIGNAL_LABEL } from "@mesh/core";
import { displayZone } from "@/lib/display-zone";
import { dayKey } from "@/lib/zone";

// ───────────── icons (from the design) ─────────────

const s = (size: number, children: React.ReactNode, extra: React.SVGProps<SVGSVGElement> = {}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden {...extra}>
    {children}
  </svg>
);

export const Icon = {
  note: (n = 18) => s(n, <><path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8l-4 3v-3H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z" /><circle cx="8.5" cy="11" r=".6" fill="currentColor" /><circle cx="12" cy="11" r=".6" fill="currentColor" /><circle cx="15.5" cy="11" r=".6" fill="currentColor" /></>, { strokeWidth: 1.6, strokeLinejoin: "round" }),
  remind: (n = 18) => s(n, <><circle cx="12" cy="13" r="7" /><path d="M12 9.5V13l2.2 2M4.5 5.5l2.5-2M19.5 5.5l-2.5-2" /></>, { strokeWidth: 1.6, strokeLinecap: "round" }),
  keep: (n = 18) => s(n, <><circle cx="12" cy="13" r="1.4" fill="currentColor" /><path d="M8.6 16.4a4.8 4.8 0 1 1 6.8 0M6 19a8.5 8.5 0 1 1 12 0" /></>, { strokeWidth: 1.6, strokeLinecap: "round" }),
  star: (n = 18) => s(n, <path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.8z" />, { strokeWidth: 1.6, strokeLinejoin: "round" }),
  starFill: (n = 14) => s(n, <path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.8z" fill="currentColor" />, { stroke: "none" }),
  done: (n = 18) => s(n, <path d="M5 12.5l4.5 4.5L19 7" />, { strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }),
  doneAll: (n = 20) => s(n, <path d="M2 12.5l4.5 4.5L16 7M11 16.5l.5.5L21 7" />, { strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" }),
  filter: (n = 20) => s(n, <path d="M3 6h18M6.5 12h11M10 18h4" />, { strokeWidth: 1.6, strokeLinecap: "round" }),
  back: (n = 18) => s(n, <path d="M15 18l-6-6 6-6" />, { strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }),
  linkOut: (n = 17) => s(n, <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />, { strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" }),
  refresh: (n = 17) => s(n, <path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4" />, { strokeWidth: 1.7, strokeLinecap: "round" }),
  home: (n = 17) => s(n, <path d="M4 10.5L12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z" />, { strokeWidth: 1.7, strokeLinejoin: "round" }),
  people: (n = 17) => s(n, <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="10" r="3" /><path d="M6.5 18.2c1.2-2.2 3.2-3.2 5.5-3.2s4.3 1 5.5 3.2" /></>, { strokeWidth: 1.7 }),
  runs: (n = 17) => s(n, <path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4" />, { strokeWidth: 1.7, strokeLinecap: "round" }),
  search: (n = 17) => s(n, <><circle cx="10.5" cy="10.5" r="6.5" /><path d="M20 20l-4.8-4.8" /></>, { strokeWidth: 1.8, strokeLinecap: "round" }),
  flame: (n = 14) => s(n, <path d="M12 21c-4 0-6.5-2.6-6.5-6 0-3.8 3.4-5.6 4-10 2.6 1.6 4.4 4 4.6 6.4.8-.8 1.3-1.9 1.4-3 1.8 1.6 3 3.9 3 6.6 0 3.4-2.5 6-6.5 6z" />, { strokeWidth: 1.8 }),
  sortI: (n = 15) => s(n, <path d="M3 6h10M3 12h7M3 18h4M17 5v14M14 16l3 3 3-3" />, { strokeWidth: 1.7, strokeLinecap: "round" }),
  sidebar: (n = 16) => s(n, <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16" /></>, { strokeWidth: 1.6 }),
  plus: (n = 16) => s(n, <path d="M12 5v14M5 12h14" />, { strokeWidth: 1.8, strokeLinecap: "round" }),
  theme: (n = 17) => s(n, <><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5v17" /><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none" /></>, { strokeWidth: 1.6 }),
  notes: (n = 17) => s(n, <><rect x="4.5" y="4" width="15" height="16" rx="2.5" /><path d="M8 9h8M8 12.5h8M8 16h5" /></>, { strokeWidth: 1.7, strokeLinecap: "round" }),
  settings: (n = 18) => s(n, <><path d="M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8z" /><path d="M12 2.8l1.6 2.4 2.8-.7.6 2.8 2.6 1.3-1.2 2.6 1.2 2.6-2.6 1.3-.6 2.8-2.8-.7L12 21.2l-1.6-2.4-2.8.7-.6-2.8-2.6-1.3 1.2-2.6-1.2-2.6 2.6-1.3.6-2.8 2.8.7z" /></>, { strokeWidth: 1.5, strokeLinejoin: "round" }),
  group: (n = 17) => s(n, <><circle cx="9" cy="9" r="3" /><circle cx="16.5" cy="10.5" r="2.4" /><path d="M3.5 19c.8-3 3-4.5 5.5-4.5s4.7 1.5 5.5 4.5M14.5 15.2c2.6-.5 4.8.7 5.8 3.6" /></>, { strokeWidth: 1.6, strokeLinecap: "round" }),
  command: (n = 16) => s(n, <path d="M9 9V6.5A2.5 2.5 0 1 0 6.5 9H9zm0 0h6m-6 0v6m6-6V6.5A2.5 2.5 0 1 1 17.5 9H15zm0 0v6m0 0h2.5a2.5 2.5 0 1 1-2.5 2.5V15zm0 0H9m0 0v2.5A2.5 2.5 0 1 1 6.5 15H9z" />, { strokeWidth: 1.5 }),
  keepOff: (n = 18) => s(n, <><circle cx="12" cy="13" r="1.4" fill="currentColor" /><path d="M8.6 16.4a4.8 4.8 0 0 1 1-7.2M15.6 9.6a4.8 4.8 0 0 1-.2 6.8M6 19A8.5 8.5 0 0 1 7.3 6.4M17 5.7A8.5 8.5 0 0 1 18 19M4 4l16 16" /></>, { strokeWidth: 1.6, strokeLinecap: "round" }),
  calArrow: (n = 18) => s(n, <><rect x="4" y="5" width="16" height="15" rx="3" /><path d="M9 3.5v3M15 3.5v3M9.5 10.5h5l-1.6-1.6M14.5 10.5l-1.6 1.6" /></>, { strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round" }),
  minus: (n = 16) => s(n, <path d="M5 12h14" />, { strokeWidth: 1.8, strokeLinecap: "round" }),
  minusCircle: (n = 18) => s(n, <><circle cx="12" cy="12" r="8.5" /><path d="M8 12h8" /></>, { strokeWidth: 1.6, strokeLinecap: "round" }),
  merge: (n = 18) => s(n, <path d="M6 4v5a5 5 0 0 0 5 5h7M15 11l3 3-3 3M6 20v-3" />, { strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" }),
  archive: (n = 18) => s(n, <><rect x="3.5" y="4.5" width="17" height="4.5" rx="1.2" /><path d="M5 9v9.5a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5V9M10 13h4" /></>, { strokeWidth: 1.6, strokeLinecap: "round" }),
  x: (n = 16) => s(n, <path d="M6 6l12 12M18 6L6 18" />, { strokeWidth: 1.8, strokeLinecap: "round" }),
  spark: (n = 20) => s(n, <path d="M12 3c.6 4.6 2.4 6.4 7 7-4.6.6-6.4 2.4-7 7-.6-4.6-2.4-6.4-7-7 4.6-.6 6.4-2.4 7-7zM18.5 15.5c.3 1.8 1 2.5 2.5 2.8-1.6.3-2.2 1-2.5 2.7-.3-1.7-1-2.4-2.5-2.7 1.5-.3 2.2-1 2.5-2.8z" />, { strokeWidth: 1.4, strokeLinejoin: "round" }),
  strength: (n = 14) => s(n, <><circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none" /><path className="w1" d="M8.6 8.6a4.8 4.8 0 0 0 0 6.8M15.4 8.6a4.8 4.8 0 0 1 0 6.8" /><path className="w2" d="M6 6a8.5 8.5 0 0 0 0 12M18 6a8.5 8.5 0 0 1 0 12" /></>, { strokeWidth: 1.8, strokeLinecap: "round" }),
  map: (n = 16) => s(n, <path d="M9 4.5l-5 2v13l5-2 6 2 5-2v-13l-5 2-6-2zM9 4.5v13M15 6.5v13" />, { strokeWidth: 1.6, strokeLinejoin: "round" }),
  pin: (n = 16) => s(n, <><path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z" /><circle cx="12" cy="10" r="2.3" /></>, { strokeWidth: 1.6 }),
  logout: (n = 16) => s(n, <path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10" />, { strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round" }),
};

// ───────────── people ─────────────

function hue(n: string) {
  let h = 0;
  for (const c of n) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

export const initials = (n: string) =>
  n.split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join("").toUpperCase() || "?";

export const firstName = (n: string) => n.trim().split(/\s+/)[0] ?? n;

// Real photo when we have one (re-hosted from LinkedIn), else coloured initials like the design.
export function Avatar({ name, avatarId, size, src, className, glow }: { name: string; avatarId?: string | null; size?: number; src?: boolean; className?: string; glow?: boolean }) {
  const h = hue(name);
  const style: React.CSSProperties = {
    ...(size ? { width: size, height: size, fontSize: Math.max(8, Math.round(size * 0.36)) } : {}),
    background: `linear-gradient(140deg,hsl(${h} 50% 56%),hsl(${(h + 45) % 360} 55% 36%))`,
    ...(glow ? { boxShadow: `0 0 70px 6px hsl(${h} 60% 50% / .22)` } : {}),
  };
  return (
    <span className={`av ${className ?? ""}`} style={style} aria-hidden>
      {avatarId ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/api/avatars/${avatarId}`} alt="" loading="lazy" decoding="async" style={{ width: "100%", height: "100%", borderRadius: "50%", objectFit: "cover" }} />
      ) : (
        initials(name)
      )}
      {src && <span className="src">in</span>}
    </span>
  );
}

// ───────────── time ─────────────

export function ago(d: Date | string | null): string {
  if (!d) return "";
  const s = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 1000));
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  return shortDate(d);
}

export function bucket(d: Date): string {
  const tz = displayZone() ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const days = Math.round((Date.parse(dayKey(tz)) - Date.parse(dayKey(tz, new Date(d)))) / 86_400_000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : days < 7 ? "This week" : days < 14 ? "Last week" : "Earlier";
}

export const relDay = (d: Date) => {
  const b = bucket(d);
  return b === "Today" || b === "Yesterday" ? b : shortDate(d);
};

export const shortDate = (d: Date | string) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: displayZone() });

export const monthYear = (p: string | null) => {
  if (!p) return null;
  const [y, m] = p.split("-");
  return m ? new Date(Number(y), Number(m) - 1, 1).toLocaleDateString("en-US", { month: "short", year: "numeric" }) : y;
};
export const dateRange = (a: string | null, b: string | null) => [monthYear(a), b ? monthYear(b) : "Current"].filter(Boolean).join(" – ");

// ───────────── signals ─────────────

export function Diff({ parts }: { parts: DiffPart[] }) {
  return (
    <>
      {parts.map((p, i) =>
        p.t === "same" ? (
          <span key={i}>{p.s}</span>
        ) : p.t === "ins" ? (
          <span key={i}><ins>{p.s.trimEnd()}</ins>{/\s$/.test(p.s) ? " " : ""}</span>
        ) : (
          <span key={i}><del>{p.s.trimEnd()}</del>{/\s$/.test(p.s) ? " " : ""}</span>
        ),
      )}
    </>
  );
}

const roleAt = (role: string | null, company: string) => `${role ?? "Role"} @ ${company}`;

// The body of a feed card: what changed, as a struck-through / highlighted diff.
export function SignalBody({ signal }: { signal: Signal }) {
  const { type, from, to, headline } = signal;
  const head = headline ? <Diff parts={diffWords(headline.old, headline.now)} /> : null;
  if (type === "headline") return head;
  if ((type === "job" || type === "promo") && to) {
    return (
      <>
        {from ? (
          <>
            {from.role === to.role ? to.role ?? "" : <Diff parts={diffWords(from.role ?? "", to.role ?? "")} />} @{" "}
            {from.company === to.company ? to.company : <><del>{from.company}</del> <ins>{to.company}</ins></>}
          </>
        ) : (
          <>Started <ins>{roleAt(to.role, to.company)}</ins></>
        )}
        {head && <><br />{head}</>}
      </>
    );
  }
  if (type === "left" && from) {
    return (
      <>
        {roleAt(from.role, from.company)} · {dateRange(from.start, null).replace(" – Current", "")} – <del>Current</del> <ins>{monthYear(from.end) ?? "ended"}</ins>{" "}
        <ins>· No current role</ins>
        {head && <><br />{head}</>}
      </>
    );
  }
  return head;
}

export const signalMeta = (signal: Signal, at: Date) => [SIGNAL_LABEL[signal.type], relDay(at), "via LinkedIn"].join(" • ");

export const FounderTag = ({ short }: { short?: boolean }) => <span className="tag">● Founder{short ? "" : " signal"}</span>;

export function SourceChip({ source }: { source?: Source | string }) {
  if (!source) return null;
  const label: Record<string, string> = { manual: "edited", linkedin_ext: "LinkedIn", pdl: "PDL", linkedin_csv: "LinkedIn export", gravatar: "Gravatar" };
  return <span className={`src-chip ${source === "manual" ? "manual" : ""}`}>{label[source] ?? source}</span>;
}

// "just now" / "5m ago" / "Oct 3": for sentences, unlike the compact ago() used in lists.
export const agoText = (d: Date | string | null) => {
  if (!d) return "never";
  const a = ago(d);
  return a === "now" ? "just now" : /\d[mhd]$/.test(a) ? `${a} ago` : a;
};

// ───────────── connected accounts ─────────────

export const ACCOUNT_STATE: Record<string, { label: string; tone: "ok" | "warn" | "bad" }> = {
  connected: { label: "Connected", tone: "ok" },
  syncing: { label: "Syncing", tone: "ok" },
  paused: { label: "Paused", tone: "warn" },
  signed_out: { label: "Signed out: sign in again", tone: "bad" },
  not_linked: { label: "Waiting for your sign-in", tone: "warn" },
  no_device: { label: "Not connected", tone: "bad" },
};

// The app's mark: a neutral "in" chip in LinkedIn blue, not LinkedIn's logo.
export const AppMark = ({ app, size = 18 }: { app: "linkedin"; size?: number }) => (
  <span className={`appmark ${app}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.5) }} aria-label="LinkedIn">
    in
  </span>
);

// Network strength: Mesh's signal icon, blue/orange/red. Here it's scored from your stars, notes, reminders
// and reconnect rhythms (the only interactions this app sees), so the tooltip says that.
export const STRENGTH_TIP = "From your stars, notes, reminders and reconnect rhythms";
export function StrengthIcon({ s }: { s: "high" | "medium" | "low" }) {
  return (
    <span className={`str ${s}`} title={`Network strength: ${s} · ${STRENGTH_TIP}`} aria-label={`Network strength ${s}`}>
      {Icon.strength(14)}
    </span>
  );
}
export function StrengthBadge({ s }: { s: "high" | "medium" | "low" }) {
  return (
    <span className={`strb ${s}`} title={STRENGTH_TIP}>
      {Icon.strength(14)}
      {s}
    </span>
  );
}
