"use client";

import { useLinkStatus } from "next/link";
import Link, { useRouter } from "./nav";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { keepInTouch, markDone, newGroup, pauseFetching, remindIn, removeNote, retryLinkedInNow, saveNote, starPerson, switchLinkedIn, syncNow } from "./edits";
import { Icon } from "./ui";

// ───────────── toast with undo ─────────────

type Toast = { id: number; msg: string; undo?: () => unknown };
let current: Toast | null = null;
const subs = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
export function toast(msg: string, undo?: () => unknown) {
  current = { id: Date.now(), msg, undo };
  subs.forEach((f) => f());
  clearTimeout(timer);
  timer = setTimeout(() => {
    current = null;
    subs.forEach((f) => f());
  }, 4200);
}
export function Toaster() {
  const t = useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => current,
    () => null,
  );
  const router = useRouter();
  if (!t) return null;
  return (
    <div className="toast" role="status">
      <span>{t.msg}</span>
      {t.undo && (
        <button
          className="tlink blue"
          onClick={async () => {
            current = null;
            subs.forEach((f) => f());
            await t.undo?.();
            router.refresh();
          }}
        >
          Undo
        </button>
      )}
    </div>
  );
}

const plusDays = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const first = (n: string) => n.trim().split(/\s+/)[0] ?? n;

// ───────────── nav ─────────────

const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {}
  },
};

export function CollapseButton({ open }: { open?: boolean }) {
  return (
    <button
      className={`ib${open ? " openNav" : ""}`}
      title={open ? "Show sidebar" : "Hide sidebar"}
      aria-label={open ? "Show sidebar" : "Hide sidebar"}
      onClick={() => {
        const c = document.getElementById("app")?.classList.toggle("collapsed");
        store.set("cs-collapsed", c ? "1" : "0");
      }}
    >
      {Icon.sidebar()}
    </button>
  );
}

// Runs before the page paints: the saved theme, and the browser's time zone in a cookie the server reads
// (lib/time.ts), so times and "today" are the user's, not the server's (UTC).
export const bootScript = `try{var t=localStorage.getItem("cs-theme");if(t)document.documentElement.dataset.theme=t;}catch(e){}try{var z=Intl.DateTimeFormat().resolvedOptions().timeZone;if(z&&document.cookie.indexOf("tz="+encodeURIComponent(z))<0)document.cookie="tz="+encodeURIComponent(z)+";path=/;max-age=31536000;samesite=lax";}catch(e){}`;
export function RestoreCollapsed() {
  useEffect(() => {
    if (store.get("cs-collapsed") === "1") document.getElementById("app")?.classList.add("collapsed");
  }, []);
  return null;
}

export function NavSearch() {
  const router = useRouter();
  const params = useSearchParams();
  const ref = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState(params.get("q") ?? "");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = /INPUT|TEXTAREA/.test((document.activeElement as HTMLElement | null)?.tagName ?? "");
      if (e.key === "/" && !typing) {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return (
    <label className="search">
      {Icon.search(15)}
      <input
        ref={ref}
        type="text"
        placeholder="Search"
        autoComplete="off"
        aria-label="Search people"
        value={q}
        onFocus={() => {
          if (!location.pathname.startsWith("/search")) router.push(`/search${q ? `?q=${encodeURIComponent(q)}` : ""}`);
        }}
        onChange={(e) => {
          setQ(e.target.value);
          router.replace(`/search?q=${encodeURIComponent(e.target.value)}`);
        }}
      />
    </label>
  );
}

// The search box on the Search page: Enter searches without reloading the page.
export function SearchForm({ q }: { q: string }) {
  const router = useRouter();
  return (
    <form
      className="search mq"
      action="/search"
      onSubmit={(e) => {
        e.preventDefault();
        const v = String(new FormData(e.currentTarget).get("q") ?? "").trim();
        router.push(v ? `/search?q=${encodeURIComponent(v)}` : "/search");
      }}
    >
      <input name="q" type="text" placeholder="Type to search…" autoComplete="off" aria-label="Search people" defaultValue={q} key={q} />
    </form>
  );
}

export const wakeAgent = () => window.postMessage({ type: "mesh-ext:run" }, window.location.origin);

// ───────────── rows ─────────────

// A row works like Mesh: the first click selects it and shows a preview in the right panel, a second
// click (or Enter, or a double-click) opens the full page. Buttons inside the row don't navigate.
export function RowLink({ href, previewHref, selected, className, children }: { href: string; previewHref?: string; selected?: boolean; className: string; children: React.ReactNode }) {
  const router = useRouter();
  const open = () => router.push(href);
  return (
    <div
      className={`${className}${selected ? " sel" : ""}`}
      tabIndex={0}
      role="link"
      aria-current={selected ? "true" : undefined}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("button,a")) return;
        if (previewHref && !selected) router.replace(previewHref, { scroll: false });
        else open();
      }}
      onDoubleClick={(e) => {
        if (!(e.target as HTMLElement).closest("button,a")) open();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) open();
      }}
    >
      {children}
    </div>
  );
}

// Clamped to two lines like the design, with Expand when it overflows.
export function ClampBody({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (el) setOverflow(el.scrollHeight > el.clientHeight + 2);
  }, []);
  return (
    <>
      <div ref={ref} className={`body${open ? " open" : ""}`}>
        {children}
      </div>
      {overflow && (
        <button className="tlink exp" onClick={() => setOpen(!open)}>
          {open ? "Collapse" : "Expand"}
        </button>
      )}
    </>
  );
}

export function RowActions({ itemKey, contactId, name }: { itemKey: string; contactId: string | null; name: string }) {
  const router = useRouter();
  const [, start] = useTransition();
  const run = (fn: () => Promise<unknown>, msg: string, undo?: () => Promise<unknown>) =>
    start(async () => {
      await fn();
      toast(msg, undo);
      router.refresh();
    });
  return (
    <span className="acts">
      {contactId && (
        <>
          <button className="ib" title="Add a note" aria-label="Add a note" onClick={() => router.push(`/people/${contactId}?compose=1`)}>
            {Icon.note()}
          </button>
          <button
            className="ib"
            title="Remind me in a week"
            aria-label="Remind me in a week"
            onClick={() => run(() => remindIn(contactId, 7), `Reminder set for ${plusDays(7)} · ${first(name)}`, () => remindIn(contactId, null))}
          >
            {Icon.remind()}
          </button>
          <button
            className="ib"
            title="Keep in touch every 30 days"
            aria-label="Keep in touch every 30 days"
            onClick={() => run(() => keepInTouch(contactId, 30), `Keeping in touch with ${first(name)} every 30 days`, () => keepInTouch(contactId, null))}
          >
            {Icon.keep()}
          </button>
          <button
            className="ib"
            title="Add to Starred"
            aria-label="Add to Starred"
            onClick={() => run(() => starPerson(contactId, true), `Added ${first(name)} to Starred`, () => starPerson(contactId, false))}
          >
            {Icon.star()}
          </button>
        </>
      )}
      <button
        className="ib"
        title="Mark as done"
        aria-label="Mark as done"
        onClick={() => run(() => markDone([itemKey], true), "Marked done", () => markDone([itemKey], false))}
      >
        {Icon.done()}
      </button>
    </span>
  );
}

export function MarkAllDone({ keys }: { keys: string[] }) {
  const router = useRouter();
  return (
    <button
      className="ib"
      title="Mark all as done"
      aria-label="Mark all as done"
      disabled={!keys.length}
      onClick={async () => {
        await markDone(keys, true);
        toast(keys.length > 1 ? `${keys.length} signals marked done` : "Marked done", () => markDone(keys, false));
        router.refresh();
      }}
    >
      {Icon.doneAll()}
    </button>
  );
}

export function FilterMenu({ current, options }: { current: string; options: { key: string; label: string; count: number }[] }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [open]);
  return (
    <>
      <button
        className="ib"
        aria-haspopup="true"
        aria-expanded={open}
        title="Filter"
        aria-label="Filter"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
        }}
      >
        {Icon.filter()}
      </button>
      {open && (
        <div className="menu" role="menu" style={{ right: 0, top: 38 }} onClick={(e) => e.stopPropagation()}>
          {options.map((o) => (
            <button
              key={o.key}
              role="menuitemradio"
              aria-checked={current === o.key}
              onClick={() => {
                setOpen(false);
                store.set("cs-filter", o.key);
                router.push(o.key === "all" ? "/" : `/?filter=${o.key}`);
              }}
            >
              {o.label}
              <span className="ct">{o.count}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

// ───────────── person page ─────────────

export function PersonActions({ id, name, starred, keep, reminder, linkedinUrl }: { id: string; name: string; starred: boolean; keep: number | null; reminder: string | null; linkedinUrl: string | null }) {
  const router = useRouter();
  const [, start] = useTransition();
  const act = (fn: () => Promise<unknown>, msg: string, undo: () => Promise<unknown>) =>
    start(async () => {
      await fn();
      toast(msg, undo);
      router.refresh();
    });
  return (
    <div className="hicons">
      <button className="ib" title="Add a note" aria-label="Add a note" onClick={() => document.getElementById("composer")?.focus()}>
        {Icon.note()}
      </button>
      <button
        className="ib"
        title={reminder ? `Reminder on ${reminder}; click to clear` : "Remind me in a week"}
        aria-label="Remind me in a week"
        aria-pressed={Boolean(reminder)}
        onClick={() =>
          reminder
            ? act(() => remindIn(id, null), "Reminder cleared", () => remindIn(id, 7))
            : act(() => remindIn(id, 7), `Reminder set for ${plusDays(7)} · ${first(name)}`, () => remindIn(id, null))
        }
      >
        {Icon.remind()}
      </button>
      <button
        className="ib"
        title={keep ? "Stop keep-in-touch" : "Keep in touch every 30 days"}
        aria-label="Keep in touch"
        aria-pressed={Boolean(keep)}
        onClick={() =>
          keep
            ? act(() => keepInTouch(id, null), `Stopped keep-in-touch for ${first(name)}`, () => keepInTouch(id, keep))
            : act(() => keepInTouch(id, 30), `Keeping in touch with ${first(name)} every 30 days`, () => keepInTouch(id, null))
        }
      >
        {Icon.keep()}
      </button>
      <button
        className="ib"
        title={starred ? "Remove from Starred" : "Add to Starred"}
        aria-label="Starred"
        aria-pressed={starred}
        onClick={() =>
          starred
            ? act(() => starPerson(id, false), `Removed ${first(name)} from Starred`, () => starPerson(id, true))
            : act(() => starPerson(id, true), `Added ${first(name)} to Starred`, () => starPerson(id, false))
        }
      >
        {starred ? Icon.starFill(18) : Icon.star()}
      </button>
      {linkedinUrl && (
        <a className="ib" href={linkedinUrl} target="_blank" rel="noopener noreferrer" title="Open LinkedIn" aria-label="Open LinkedIn">
          {Icon.linkOut()}
        </a>
      )}
    </div>
  );
}

export function Composer({ contactId, autoFocus, remindFirst }: { contactId: string; autoFocus?: boolean; remindFirst?: boolean }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [remind, setRemind] = useState(Boolean(remindFirst));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const r = await saveNote(contactId, text, remind ? 7 : null);
      if (r?.error) return setError(r.error);
      setText("");
      setRemind(false);
      setError(null);
      toast(remind ? `Note saved · reminder ${plusDays(7)}` : "Note saved");
      router.refresh();
    });
  return (
    <div className="composer">
      <span className="plus">+</span>
      <div className="cbox">
        <textarea
          id="composer"
          autoFocus={autoFocus}
          placeholder="Add a note, set a reminder…"
          aria-label="Add a note"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              save();
            }
          }}
        />
        <div className="cbar">
          <button className="ib" aria-pressed={remind} title="Also remind me in a week" aria-label="Also remind me in a week" onClick={() => setRemind(!remind)}>
            {Icon.remind(16)}
          </button>
          {remind && <span className="cap">Remind me {plusDays(7)}</span>}
          <button className="tlink blue save" disabled={pending || !text.trim()} onClick={save}>
            {pending ? "Saving…" : "Save ⌘↵"}
          </button>
        </div>
        {error && <div className="err">{error}</div>}
      </div>
    </div>
  );
}

// Esc on a person page goes back, like the design.
export function EscBack({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = /INPUT|TEXTAREA/.test((document.activeElement as HTMLElement | null)?.tagName ?? "");
      if (e.key === "Escape" && !typing) router.push(href);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [href, router]);
  return null;
}

// ───────────── run panel ─────────────

export function RunControls({ paused, linkedInPaused }: { paused: boolean; linkedInPaused?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <div className="pacts">
      {linkedInPaused && (
        <button
          className="tlink blue"
          disabled={pending}
          title="Lift LinkedIn's pause now. If LinkedIn refuses again, the next pause is longer."
          onClick={() =>
            start(async () => {
              await retryLinkedInNow();
              wakeAgent();
              toast("Retrying now");
              router.refresh();
            })
          }
        >
          ↻ Retry now
        </button>
      )}
      <button
        className="tlink"
        disabled={pending}
        onClick={() =>
          start(async () => {
            await pauseFetching(!paused);
            if (paused) wakeAgent();
            toast(paused ? "Fetching resumed" : "Fetching paused");
            router.refresh();
          })
        }
      >
        {paused ? "▶ Resume" : "❚❚ Pause"}
      </button>
      <button
        className="tlink"
        disabled={pending}
        onClick={() =>
          start(async () => {
            await syncNow();
            wakeAgent();
            toast("Syncing connections now");
            router.refresh();
          })
        }
      >
        Sync now →
      </button>
    </div>
  );
}

// The clicked item lights up at once and a bar runs along the top while the page loads, so a click on a
// slow connection never looks ignored.
export function NavLink({ href, current, children }: { href: string; current: boolean; children: React.ReactNode }) {
  return (
    <Link className="nitem" href={href} aria-current={current ? "page" : "false"}>
      <NavPending />
      {children}
    </Link>
  );
}

function NavPending() {
  const { pending } = useLinkStatus();
  return pending ? (
    <>
      <span className="nav-pending" aria-hidden="true" />
      <span className="nav-progress" role="progressbar" aria-label="Loading" />
    </>
  ) : null;
}

// Unbinds the LinkedIn account and removes what it imported, after an explicit confirmation.
export function SwitchAccountButton({ current }: { current: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      className="tlink blue"
      disabled={pending}
      onClick={() => {
        const ok = window.confirm(
          `Switch LinkedIn account?\n\n` +
            `This removes ${current ? `everything imported from ${current}` : "everything imported from LinkedIn so far"}: ` +
            `those contacts, their notes, reminders and history. People you added yourself stay.\n\n` +
            `Then sign in to the LinkedIn account you want in the Mac app (or Chrome) and it syncs from scratch.`,
        );
        if (!ok) return;
        start(async () => {
          const r = await switchLinkedIn();
          wakeAgent();
          toast(`Removed ${r.removed} imported contacts. Waiting for your LinkedIn account…`);
          router.refresh();
        });
      }}
    >
      {pending ? "Switching…" : "Switch LinkedIn account…"}
    </button>
  );
}

// The sidebar's "New group" button.
export function NewGroupButton() {
  const [pending, start] = useTransition();
  return (
    <button className="ib" title="New group" aria-label="New group" disabled={pending} onClick={() => start(() => newGroup())}>
      {Icon.plus(14)}
    </button>
  );
}

// "Delete" on a note in someone's timeline.
export function DeleteNote({ id }: { id: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button className="del-note" title="Delete note" disabled={pending} onClick={() => start(async () => (await removeNote(id), router.refresh()))}>
      Delete
    </button>
  );
}
