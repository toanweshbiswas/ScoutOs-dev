"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import {
  archivePeople, askNetwork, editGroup, findPeople, groupMembers, ignoreDuplicates, logout, mergeDuplicates, newGroup,
  reconnectDone, relatePeople, removeGroup, starPerson, syncNow, updatePrefs,
} from "@/app/actions";
import type { AskAnswer } from "@/lib/ask";
import type { PersonRef } from "@/lib/feed";
import { toast, wakeAgent } from "./client";
import { Icon } from "./ui";

const av = (p: PersonRef, size = 22) =>
  p.avatarId ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img className="av" src={`/api/avatars/${p.avatarId}`} alt="" width={size} height={size} style={{ width: size, height: size }} loading="lazy" />
  ) : (
    <span className="av" style={{ width: size, height: size, fontSize: size * 0.38, background: hue(p.name) }}>
      {p.name.trim()[0]?.toUpperCase() ?? "?"}
    </span>
  );

function hue(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `linear-gradient(135deg, hsl(${h} 55% 55%), hsl(${(h + 40) % 360} 60% 45%))`;
}

function useOutside(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    // Closes after the click has finished: React listens on the document too (so stopPropagation inside a
    // menu doesn't stop this), and closing mid-click would remove a menu's form before it submits (Sign out).
    const onClick = () => setTimeout(close, 0);
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);
}

// ───────────── people picker ─────────────

// A small search-as-you-type dialog for choosing someone: add to a group, related people, a note, a reminder.
export function PeoplePicker({ title, onPick, onClose, exclude = [] }: { title: string; onPick: (p: PersonRef) => void; onClose: () => void; exclude?: string[] }) {
  const [q, setQ] = useState("");
  const [list, setList] = useState<PersonRef[]>([]);
  const [i, setI] = useState(0);
  const seq = useRef(0);
  const shown = list.filter((p) => !exclude.includes(p.id));
  useEffect(() => {
    const n = ++seq.current;
    const t = setTimeout(async () => {
      // One retry: the first call can fail while the server is busy (or recompiling in development).
      const r = await findPeople(q).catch(() => new Promise<PersonRef[]>((ok) => setTimeout(() => findPeople(q).then(ok, () => ok([])), 400)));
      if (n === seq.current) {
        setList(r);
        setI(0);
      }
    }, 120);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="picker" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="cap" style={{ padding: "12px 14px 6px" }}>{title}</div>
        <input
          autoFocus
          className="picker-in"
          placeholder="Search people…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            if (e.key === "ArrowDown") (e.preventDefault(), setI((x) => Math.min(x + 1, shown.length - 1)));
            if (e.key === "ArrowUp") (e.preventDefault(), setI((x) => Math.max(x - 1, 0)));
            if (e.key === "Enter" && shown[i]) onPick(shown[i]);
          }}
        />
        <div className="picker-list" role="listbox">
          {shown.length === 0 && <div className="small muted" style={{ padding: "10px 14px" }}>{q ? "No one matches." : "Type a name."}</div>}
          {shown.map((p, k) => (
            <button key={p.id} role="option" aria-selected={k === i} onMouseEnter={() => setI(k)} onClick={() => onPick(p)}>
              {av(p)}
              <span>{p.name}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

// ───────────── create menu + keyboard shortcuts ─────────────

type PickFor = null | "note" | "reminder";

export function CreateMenu() {
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<PickFor>(null);
  const router = useRouter();
  useOutside(open, () => setOpen(false));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || isTyping(e)) return;
      if (e.code === "KeyN") (e.preventDefault(), setPick("note"));
      if (e.code === "KeyR") (e.preventDefault(), setPick("reminder"));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return (
    <>
      <button
        aria-haspopup="true"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
        }}
      >
        {open ? <span style={{ transform: "rotate(45deg)", display: "grid" }}>{Icon.plus()}</span> : Icon.plus()}
        <span>Create new</span>
      </button>
      {open && (
        <div className="menu create" role="menu" style={{ left: 16, bottom: 56, minWidth: 240 }} onClick={(e) => e.stopPropagation()}>
          <div className="mh cap">Create</div>
          <button role="menuitem" onClick={() => (setOpen(false), router.push("/people?add=1"))}>
            {Icon.people(16)}Person<span className="keys"><span className="kbd">P</span></span>
          </button>
          <button role="menuitem" onClick={() => (setOpen(false), setPick("note"))}>
            {Icon.note(16)}Note<span className="keys"><span className="kbd">⌥</span><span className="kbd">N</span></span>
          </button>
          <button role="menuitem" onClick={() => (setOpen(false), setPick("reminder"))}>
            {Icon.remind(16)}Reminder<span className="keys"><span className="kbd">⌥</span><span className="kbd">R</span></span>
          </button>
          <button role="menuitem" onClick={() => (setOpen(false), void newGroup())}>
            {Icon.group(16)}Group
          </button>
          <div className="msep" />
          <button
            role="menuitem"
            onClick={async () => {
              setOpen(false);
              await syncNow();
              wakeAgent();
              toast("Syncing connections now");
              router.refresh();
            }}
          >
            {Icon.runs(16)}Sync connections now
          </button>
        </div>
      )}
      {pick && (
        <PeoplePicker
          title={pick === "note" ? "Note about…" : "Remind me about…"}
          onClose={() => setPick(null)}
          onPick={(p) => {
            setPick(null);
            router.push(`/people/${p.id}?compose=1${pick === "reminder" ? "&remind=1" : ""}`);
          }}
        />
      )}
    </>
  );
}

const isTyping = (e: KeyboardEvent) => {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));
};


// Two-key "G then X" navigation like Mesh, plus single keys. Ignored while typing.
export function Shortcuts() {
  const router = useRouter();
  useEffect(() => {
    let g = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e)) return;
      const k = e.key.toLowerCase();
      if (Date.now() - g < 1200) {
        g = 0;
        const to = { h: "/", p: "/people", n: "/notes", s: "/groups/starred", a: "/ask", ",": "/settings" }[k];
        if (to) (e.preventDefault(), router.push(to));
        return;
      }
      if (k === "g") g = Date.now();
      else if (k === "?") (e.preventDefault(), router.push("/settings?s=shortcuts"));
      else if (k === "p") (e.preventDefault(), router.push("/people?add=1"));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [router]);
  return null;
}

// ───────────── account menu (top right) ─────────────

export function AccountMenu({ initial, unread, activity, version }: { initial: string; unread: number; activity: { key: string; at: string; text: string; via: string; group: string }[]; version: string }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const [seen, setSeen] = useState(false);
  useOutside(open, () => setOpen(false));
  const shown = all ? activity : activity.slice(0, 4);
  let group = "";
  return (
    <div className="acctmenu">
      <button
        className="me"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label="Account and activity"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
          setSeen(true);
        }}
      >
        {initial}
        {unread > 0 && !seen && <i className="me-dot" />}
      </button>
      {open && (
        <div className="menu acct-pop" role="menu" onClick={(e) => e.stopPropagation()}>
          <div className="acct-head">
            <span className="cap">SapienOs</span>
            <span className="cap" style={{ color: "var(--fg-3)" }}>{version}</span>
          </div>
          <div className="acct-act">
            {activity.length === 0 && <div className="small muted" style={{ padding: "8px 0" }}>Nothing new yet.</div>}
            {shown.map((a) => {
              const head = a.group !== group ? <div className="cap acct-g" key={`g${a.group}`}>{a.group}</div> : null;
              group = a.group;
              return (
                <div key={a.key}>
                  {head}
                  <div className="acct-ev">
                    <i />
                    <div>
                      <div>{a.text}</div>
                      <div className="cap">{a.at} • {a.via}</div>
                    </div>
                  </div>
                </div>
              );
            })}
            {activity.length > 4 && (
              <button className="tlink" style={{ marginTop: 6 }} onClick={() => setAll(!all)}>
                {all ? "Show less" : "See all"}
              </button>
            )}
          </div>
          <div className="acct-links">
            <Link href="/settings" role="menuitem" onClick={() => setOpen(false)}>
              {Icon.settings(16)}Settings<span className="keys"><span className="kbd">G</span><span className="cap">then</span><span className="kbd">,</span></span>
            </Link>
            <Link href="/settings?s=shortcuts" role="menuitem" onClick={() => setOpen(false)}>
              {Icon.command(16)}Keyboard shortcuts<span className="keys"><span className="kbd">?</span></span>
            </Link>
            <Link href="/runs" role="menuitem" onClick={() => setOpen(false)}>
              {Icon.runs(16)}Sync &amp; limits
            </Link>
          </div>
          <div className="acct-links">
            <form action={logout}>
              <button role="menuitem">{Icon.logout(16)}Sign out</button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

// The workspace name at the top of the sidebar: who you're signed in as, and Sign out. Always on screen,
// unlike the account menu in the details panel, which narrow windows and some pages hide.
export function WorkspaceMenu({ workspace, email, admin }: { workspace: string; email: string | null; admin?: boolean }) {
  const [open, setOpen] = useState(false);
  useOutside(open, () => setOpen(false));
  return (
    <div className="ws-wrap">
      <button
        className="ws"
        aria-haspopup="true"
        aria-expanded={open}
        title={email ?? workspace}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
        }}
      >
        <i />
        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{workspace}</span>
      </button>
      {open && (
        <div className="menu ws-pop" role="menu" onClick={(e) => e.stopPropagation()}>
          {email && (
            <div className="mh">
              <div className="cap">Signed in as</div>
              <div className="ws-email">{email}</div>
            </div>
          )}
          <Link href="/settings" className="mitem" role="menuitem" onClick={() => setOpen(false)}>
            {Icon.settings(16)}Settings
          </Link>
          <Link href="/runs" className="mitem" role="menuitem" onClick={() => setOpen(false)}>
            {Icon.runs(16)}Sync &amp; limits
          </Link>
          {admin && (
            <Link href="/admin" className="mitem" role="menuitem" onClick={() => setOpen(false)}>
              {Icon.people(16)}Admin
            </Link>
          )}
          <div className="msep" />
          <form action={logout}>
            <button role="menuitem" style={{ width: "100%" }}>
              {Icon.logout(16)}Sign out
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

// ───────────── groups ─────────────

export function GroupName({ id, name, autoEdit }: { id: string; name: string; autoEdit?: boolean }) {
  const [v, setV] = useState(name);
  const router = useRouter();
  const save = async () => {
    if (v.trim() === name) return;
    const r = await editGroup(id, { name: v });
    if (r?.error) (toast(r.error), setV(name));
    router.refresh();
  };
  return (
    <input
      className="gname"
      aria-label="Group name"
      value={v}
      autoFocus={autoEdit}
      onFocus={(e) => autoEdit && e.target.select()}
      onChange={(e) => setV(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      maxLength={80}
    />
  );
}

export function GroupColors({ id, current, colors }: { id: string; current: string; colors: Record<string, string> }) {
  const router = useRouter();
  const [, start] = useTransition();
  return (
    <div className="swatches" role="radiogroup" aria-label="Group color">
      {Object.entries(colors).map(([k, c]) => (
        <button
          key={k}
          role="radio"
          aria-checked={k === current}
          aria-label={k}
          title={k}
          style={{ ["--c" as string]: c }}
          onClick={() => start(async () => (await editGroup(id, { color: k as never }), router.refresh()))}
        />
      ))}
    </div>
  );
}

export function CadencePicker({ current, onPick, options }: { current: number | null; onPick: (days: number | null) => Promise<unknown>; options: { days: number | null; label: string; short: string }[] }) {
  const router = useRouter();
  const [, start] = useTransition();
  return (
    <div className="cadence" role="radiogroup" aria-label="Reconnect rhythm">
      {options.map((o) => (
        <button
          key={o.short}
          role="radio"
          aria-checked={o.days === current}
          title={o.label}
          aria-label={o.label}
          onClick={() => start(async () => (await onPick(o.days), router.refresh()))}
        >
          {o.days === null ? Icon.keepOff(22) : <span className="cad-ic">{Icon.calArrow(22)}<b>{o.short}</b></span>}
        </button>
      ))}
    </div>
  );
}

export function GroupCadence({ id, current, options }: { id: string; current: number | null; options: { days: number | null; label: string; short: string }[] }) {
  return <CadencePicker current={current} options={options} onPick={(d) => editGroup(id, { cadenceDays: d })} />;
}

// `big` is the inline "+" in the empty state; only the header button listens for the A key, so one press
// opens one picker.
export function GroupAddPeople({ groupId, existing, big }: { groupId: string; existing: string[]; big?: boolean }) {
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<string[]>([]);
  const router = useRouter();
  useEffect(() => {
    if (big) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e) && e.key.toLowerCase() === "a") (e.preventDefault(), setOpen(true));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [big]);
  return (
    <>
      <button className={big ? "kbd-inline" : "ib"} title="Add people (A)" aria-label="Add people" onClick={() => setOpen(true)}>
        {big ? "+" : Icon.plus(18)}
      </button>
      {open && (
        <PeoplePicker
          title="Add to group"
          exclude={[...existing, ...added]}
          onClose={() => setOpen(false)}
          onPick={async (p) => {
            setAdded((a) => [...a, p.id]);
            const r = await groupMembers(groupId, [p.id], true);
            toast(r?.error ?? `Added ${p.name}`);
            router.refresh();
          }}
        />
      )}
    </>
  );
}

export function GroupDelete({ id, name }: { id: string; name: string }) {
  return (
    <button
      className="tlink"
      onClick={async () => {
        if (confirm(`Delete the group “${name}”? The people in it stay in your contacts.`)) await removeGroup(id);
      }}
    >
      Delete group
    </button>
  );
}

export function GroupMemberRemove({ groupId, contactId, name }: { groupId: string; contactId: string; name: string }) {
  const router = useRouter();
  return (
    <button
      className="ib"
      title="Remove from group"
      aria-label={`Remove ${name} from group`}
      onClick={async () => {
        await groupMembers(groupId, [contactId], false);
        toast(`Removed ${name}`, async () => (await groupMembers(groupId, [contactId], true), router.refresh()));
        router.refresh();
      }}
    >
      {Icon.minus(16)}
    </button>
  );
}

// ───────────── related people ─────────────

export function AddRelated({ contactId, existing }: { contactId: string; existing: string[] }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  return (
    <>
      <button className="addrel" onClick={() => setOpen(true)}>
        {Icon.people(18)}Add related people
      </button>
      {open && (
        <PeoplePicker
          title="Related to…"
          exclude={[contactId, ...existing]}
          onClose={() => setOpen(false)}
          onPick={async (p) => {
            setOpen(false);
            const r = await relatePeople(contactId, p.id, true);
            if (r?.error) toast(r.error);
            router.refresh();
          }}
        />
      )}
    </>
  );
}

export function RemoveRelated({ contactId, otherId }: { contactId: string; otherId: string }) {
  const router = useRouter();
  return (
    <button className="ib rel-x" title="Remove" aria-label="Remove related person" onClick={async () => (await relatePeople(contactId, otherId, false), router.refresh())}>
      {Icon.x(12)}
    </button>
  );
}

// ───────────── People: selection, bulk actions, sort ─────────────

let selected = new Set<string>();
const selSubs = new Set<() => void>();
const emit = () => selSubs.forEach((f) => f());
const useSelection = () =>
  useSyncExternalStore(
    (f) => (selSubs.add(f), () => selSubs.delete(f)),
    () => selected,
    () => selected,
  );

export function RowCheck({ id }: { id: string }) {
  const sel = useSelection();
  const on = sel.has(id);
  return (
    <button
      className={`box${on ? " on" : ""}`}
      role="checkbox"
      aria-checked={on}
      aria-label="Select"
      onClick={(e) => {
        e.stopPropagation();
        const next = new Set(selected);
        if (on) next.delete(id);
        else next.add(id);
        selected = next;
        emit();
      }}
    />
  );
}

export function BulkBar({ groups, archived }: { groups: { id: string; name: string }[]; archived?: boolean }) {
  const sel = useSelection();
  const router = useRouter();
  const [menu, setMenu] = useState(false);
  useOutside(menu, () => setMenu(false));
  const pathname = usePathname();
  useEffect(() => {
    selected = new Set();
    emit();
  }, [pathname]);
  if (sel.size === 0) return null;
  const ids = [...sel];
  const clear = () => ((selected = new Set()), emit());
  const done = (msg: string, undo?: () => Promise<unknown>) => {
    clear();
    toast(msg, undo && (async () => (await undo(), router.refresh())));
    router.refresh();
  };
  return (
    <div className="bulk">
      <span>{sel.size} selected</span>
      {!archived && (
        <>
          <button className="tlink" onClick={async () => (await Promise.all(ids.map((id) => starPerson(id, true))), done(`Starred ${ids.length}`))}>
            Star
          </button>
          <span style={{ position: "relative" }}>
            <button className="tlink" onClick={(e) => (e.stopPropagation(), setMenu(!menu))} disabled={!groups.length} title={groups.length ? "" : "Create a group first"}>
              Add to group
            </button>
            {menu && (
              <div className="menu" style={{ top: 26, left: 0, minWidth: 180 }} onClick={(e) => e.stopPropagation()}>
                {groups.map((g) => (
                  <button key={g.id} onClick={async () => (setMenu(false), await groupMembers(g.id, ids, true), done(`Added ${ids.length} to ${g.name}`))}>
                    {g.name}
                  </button>
                ))}
              </div>
            )}
          </span>
        </>
      )}
      <button
        className="tlink"
        onClick={async () => {
          await archivePeople(ids, !archived);
          done(archived ? `Restored ${ids.length}` : `Archived ${ids.length}`, () => archivePeople(ids, Boolean(archived)));
        }}
      >
        {archived ? "Restore" : "Archive"}
      </button>
      <button className="tlink" onClick={clear}>
        Clear
      </button>
    </div>
  );
}

export function SortMenu({ current, options, hrefFor }: { current: string; options: [string, string][]; hrefFor: Record<string, string> }) {
  const [open, setOpen] = useState(false);
  useOutside(open, () => setOpen(false));
  const label = options.find(([k]) => k === current)?.[1] ?? options[0][1];
  return (
    <span style={{ position: "relative" }}>
      <button className="sort" aria-haspopup="true" aria-expanded={open} onClick={(e) => (e.stopPropagation(), setOpen(!open))}>
        {label} {Icon.sortI()}
      </button>
      {open && (
        <div className="menu" role="menu" style={{ right: 0, top: 34, minWidth: 190 }} onClick={(e) => e.stopPropagation()}>
          <div className="mh cap">Sort by</div>
          {options.map(([k, l]) => (
            <Link key={k} role="menuitemradio" aria-checked={k === current} href={hrefFor[k]} onClick={() => setOpen(false)} className="mitem">
              {l}
            </Link>
          ))}
        </div>
      )}
    </span>
  );
}

// ───────────── duplicates ─────────────

export function DuplicateActions({ ids, primary, compact }: { ids: string[]; primary: string; compact?: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const merge = () =>
    start(async () => {
      const r = await mergeDuplicates(primary, ids.filter((x) => x !== primary));
      toast(r?.error ?? `Merged ${ids.length} into one person`);
      router.refresh();
    });
  const ignore = () =>
    start(async () => {
      await ignoreDuplicates(ids);
      toast("Marked as not duplicates");
      router.refresh();
    });
  if (compact)
    return (
      <span className="acts dup-acts">
        <button className="ib" title="Not duplicates" aria-label="Not duplicates" onClick={(e) => (e.preventDefault(), e.stopPropagation(), ignore())} disabled={busy}>
          {Icon.minusCircle(18)}
        </button>
        <button className="ib" title="Merge" aria-label="Merge" onClick={(e) => (e.preventDefault(), e.stopPropagation(), merge())} disabled={busy}>
          {Icon.merge(18)}
        </button>
      </span>
    );
  return (
    <div className="dup-btns">
      <button className="btn ghost" onClick={ignore} disabled={busy}>
        Ignore
      </button>
      <button className="btn" onClick={merge} disabled={busy}>
        {busy ? "Merging…" : "Merge"}
      </button>
    </div>
  );
}

// ───────────── reconnect ─────────────

export function ReconnectDone({ itemKey, ids }: { itemKey: string; ids: string[] }) {
  const router = useRouter();
  return (
    <span className="acts">
      <button
        className="ib"
        title="Done: I reached out"
        aria-label="Mark reconnected"
        onClick={async () => {
          await reconnectDone([itemKey], ids);
          toast("Marked done · their rhythm restarts today");
          router.refresh();
        }}
      >
        {Icon.done()}
      </button>
    </span>
  );
}

// ───────────── settings bits ─────────────

export function PrefToggle({ name, on, label }: { name: "showNotes" | "showFounderWatch"; on: boolean; label: string }) {
  const router = useRouter();
  const [v, setV] = useState(on);
  return (
    <button
      className="switch"
      role="switch"
      aria-checked={v}
      aria-label={label}
      onClick={async () => {
        setV(!v);
        await updatePrefs({ [name]: !v });
        router.refresh();
      }}
    >
      <i />
    </button>
  );
}

export function ReminderTime({ value }: { value: string }) {
  const router = useRouter();
  return (
    <label className="timebox">
      <input
        type="time"
        defaultValue={value}
        aria-label="Default reminder time"
        onChange={async (e) => {
          const r = await updatePrefs({ reminderTime: e.target.value });
          if (r?.error) toast(r.error);
          router.refresh();
        }}
      />
    </label>
  );
}

export function ThemeChoice() {
  const [t, setT] = useState<string | null>(null);
  useEffect(() => {
    try {
      setT(localStorage.getItem("cs-theme") ?? "system");
    } catch {
      setT("system");
    }
  }, []);
  const pick = (v: string) => {
    setT(v);
    try {
      if (v === "system") {
        localStorage.removeItem("cs-theme");
        delete document.documentElement.dataset.theme;
      } else {
        localStorage.setItem("cs-theme", v);
        document.documentElement.dataset.theme = v;
      }
    } catch {
      /* private window: applies for this page only */
    }
  };
  return (
    <div className="seg" role="radiogroup" aria-label="Theme">
      {(["system", "light", "dark"] as const).map((v) => (
        <button key={v} role="radio" aria-checked={t === v} onClick={() => pick(v)}>
          {v[0].toUpperCase() + v.slice(1)}
        </button>
      ))}
    </div>
  );
}

export function CloseSettings() {
  const router = useRouter();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !isTyping(e) && router.push("/");
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [router]);
  return (
    <Link className="ib set-x" href="/" aria-label="Close settings" title="Close (Esc)">
      {Icon.x(18)}
    </Link>
  );
}

// ───────────── map ─────────────

export interface MapPoint {
  key: string;
  label: string;
  x: number;
  y: number;
  people: PersonRef[];
  count: number;
}

// Clusters points that sit close together at the current zoom, like Mesh's map. Zoom with the buttons,
// the wheel or a pinch; drag to pan. Clicking a cluster lists its people in the right panel.
export function WorldMap({ land, points, w, h, selected, unplaced }: { land: string; points: MapPoint[]; w: number; h: number; selected?: string; unplaced: number }) {
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const box = useRef<HTMLDivElement>(null);
  const [px, setPx] = useState(1.5); // map units per screen pixel, so pins stay the same size on screen
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setPx(Math.max(w / el.clientWidth, h / el.clientHeight)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [w, h]);
  // Start zoomed so the map fills a tall column, centred on where most people are.
  useEffect(() => {
    const el = box.current;
    if (!el || !points.length) return;
    const aspect = el.clientHeight / Math.max(1, el.clientWidth);
    const k = Math.min(2.2, Math.max(1, aspect / (h / w)));
    const n = points.reduce((a, p) => a + p.count, 0);
    const cx = points.reduce((a, p) => a + p.x * p.count, 0) / n;
    const cy = points.reduce((a, p) => a + p.y * p.count, 0) / n;
    setView({ k, x: Math.min(0, Math.max(w - w * k, w / 2 - cx * k)), y: Math.min(0, Math.max(h - h * k, h / 2 - cy * k)) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const router = useRouter();
  const clusters = useMemo(() => {
    const r = (46 * px) / view.k;
    const out: (MapPoint & { keys: string[] })[] = [];
    for (const p of [...points].sort((a, b) => b.count - a.count)) {
      const c = out.find((o) => (o.x - p.x) ** 2 + (o.y - p.y) ** 2 < r * r);
      if (c) {
        c.count += p.count;
        c.keys.push(p.key);
        if (c.people.length < 3) c.people = [...c.people, ...p.people].slice(0, 3);
      } else out.push({ ...p, keys: [p.key] });
    }
    return out;
  }, [points, view.k, px]);
  const zoom = (f: number, cx = w / 2, cy = h / 2) =>
    setView((v) => {
      const k = Math.min(24, Math.max(1, v.k * f));
      const x = Math.min(0, Math.max(w - w * k, cx - ((cx - v.x) * k) / v.k));
      const y = Math.min(0, Math.max(h - h * k, cy - ((cy - v.y) * k) / v.k));
      return { x, y, k };
    });
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoom(e.deltaY < 0 ? 1.25 : 0.8, ((e.clientX - r.left) / r.width) * w, ((e.clientY - r.top) / r.height) * h);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="map" ref={box}>
      <svg
        ref={svg}
        viewBox={`0 0 ${w} ${h}`}
        role="img"
        aria-label={`Map of ${points.reduce((n, p) => n + p.count, 0)} people`}
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || !svg.current) return;
          const s = w / svg.current.getBoundingClientRect().width;
          const dx = (e.clientX - d.x) * s;
          const dy = (e.clientY - d.y) * s;
          if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
          setView((v) => ({ ...v, x: Math.min(0, Math.max(w - w * v.k, d.vx + dx)), y: Math.min(0, Math.max(h - h * v.k, d.vy + dy)) }));
        }}
        onPointerUp={() => setTimeout(() => (drag.current = null), 0)}
        onPointerLeave={() => (drag.current = null)}
      >
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          <path d={land} className="land" />
        </g>
        {clusters.map((c) => {
          const cx = c.x * view.k + view.x;
          const cy = c.y * view.k + view.y;
          if (cx < -30 || cy < -30 || cx > w + 30 || cy > h + 30) return null;
          const on = c.keys.includes(selected ?? "");
          return (
            <g
              key={c.keys.join("|")}
              className={`pin${on ? " on" : ""}`}
              transform={`translate(${cx} ${cy})`}
              onClick={() => {
                if (drag.current?.moved) return;
                if (c.keys.length > 1 && view.k < 24) zoom(2.5, cx, cy);
                else router.replace(`/people?tab=map&place=${encodeURIComponent(c.keys[0])}`, { scroll: false });
              }}
            >
              <title>{`${c.keys.length > 1 ? `${c.keys.length} places` : c.label} · ${c.count}`}</title>
              {c.people.slice(0, 3).map((p, i) => (
                <g key={p.id} transform={`translate(${(i - (Math.min(3, c.people.length) - 1) / 2) * 14 * px} ${i % 2 ? -9 * px : 0})`}>
                  <circle r={15 * px} className="pin-ring" style={{ strokeWidth: 1.5 * px }} />
                  {p.avatarId ? (
                    <>
                      <clipPath id={`m${c.key}${i}`}>
                        <circle r={13.5 * px} />
                      </clipPath>
                      <image href={`/api/avatars/${p.avatarId}`} x={-13.5 * px} y={-13.5 * px} width={27 * px} height={27 * px} clipPath={`url(#m${c.key}${i})`} preserveAspectRatio="xMidYMid slice" />
                    </>
                  ) : (
                    <>
                      <circle r={13.5 * px} fill={`hsl(${[...p.name].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 0)} 50% 50%)`} />
                      <text textAnchor="middle" dy={4.5 * px} className="pin-i" style={{ fontSize: 13 * px }}>{p.name.trim()[0]?.toUpperCase()}</text>
                    </>
                  )}
                </g>
              ))}
              {c.count > 1 && (
                <text y={30 * px} textAnchor="middle" className="pin-n" style={{ fontSize: 12 * px, strokeWidth: 3 * px }}>
                  {c.count.toLocaleString()}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <div className="map-zoom">
        <button className="ib" aria-label="Zoom in" onClick={() => zoom(1.6)}>{Icon.plus(18)}</button>
        <button className="ib" aria-label="Zoom out" onClick={() => zoom(1 / 1.6)}>{Icon.minus(18)}</button>
      </div>
      {unplaced > 0 && <div className="map-note cap">{unplaced.toLocaleString()} without a known location</div>}
    </div>
  );
}

// ───────────── ask ─────────────

export function AskBox({ examples, keyed }: { examples: string[]; keyed: boolean }) {
  const [q, setQ] = useState("");
  const [busy, start] = useTransition();
  const [res, setRes] = useState<{ q: string; a: AskAnswer } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const router = useRouter();
  const go = (question: string) =>
    start(async () => {
      setErr(null);
      const r = await askNetwork(question);
      if ("error" in r) setErr(r.error);
      else {
        setRes({ q: question, a: r });
        setQ("");
        router.refresh();
      }
    });
  return (
    <div className="ask">
      <div className="ask-body">
        {!res && !busy && (
          <div className="ask-empty">
            {Icon.spark(28)}
            <b>What can I ask?</b>
            <span>Who you know by role, company, skill, place or interest.</span>
            <div className="ask-ex">
              {examples.map((e) => (
                <button key={e} onClick={() => go(e)}>
                  {e}
                </button>
              ))}
            </div>
            <span className="cap" style={{ marginTop: 18 }}>
              {keyed ? "Answers by Claude from your contacts" : "Answers by keyword match on your contacts · add ANTHROPIC_API_KEY for Claude"}
            </span>
          </div>
        )}
        {busy && <div className="ask-empty"><span className="muted">Looking through your contacts…</span></div>}
        {res && !busy && <AskResult q={res.q} a={res.a} />}
        {err && <div className="err" style={{ padding: "0 35px" }}>{err}</div>}
      </div>
      <form
        className="ask-in"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) go(q.trim());
        }}
      >
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask about your network…" maxLength={500} aria-label="Question" disabled={busy} />
      </form>
    </div>
  );
}

export function AskResult({ q, a }: { q: string; a: AskAnswer }) {
  return (
    <div className="ask-res">
      <div className="ask-q">{q}</div>
      <p>{a.text}</p>
      <div className="ask-people">
        {a.people.map((p) => (
          <Link key={p.id} href={`/people/${p.id}`} className="ask-p">
            {av(p, 28)}
            <span style={{ minWidth: 0 }}>
              <b>{p.name}</b>
              <small>{p.why}</small>
            </span>
          </Link>
        ))}
      </div>
      <span className="cap" style={{ color: "var(--fg-3)" }}>{a.mode === "claude" ? "Answered by Claude" : "Keyword match"}</span>
    </div>
  );
}
