import Link from "next/link";
import { SIGNAL_LABEL } from "@mesh/core";
import { AppMark, Avatar, FounderTag, Icon, SignalBody, StrengthBadge, agoText, dateRange, firstName, shortDate } from "./ui";
import { AddRelated, RemoveRelated } from "./crm-client";
import { GROUP_COLORS, type GroupColor } from "@/lib/crm";
import { MAP_H, MAP_W, placeOf, project, worldLand } from "@/lib/geo";
import { currentUser } from "@/lib/auth";
import { loadPerson, type PersonPage } from "@/lib/feed";

// The right-hand panel, as in Mesh. "preview" is what you see when a row is selected (Home, People,
// Notes, Search); "side" sits next to a person's own page and holds the details that aren't on it.
export async function PersonPanel({ id, mode }: { id: string | null | undefined; mode: "preview" | "side" }) {
  if (!id) return <EmptyPanel />;
  const { userId } = await currentUser();
  const p = await loadPerson(userId, id);
  if (!p) return <EmptyPanel />;
  return mode === "preview" ? <Preview p={p} /> : <Side p={p} />;
}

function EmptyPanel() {
  return <div className="pp-empty">Select someone to see them here.</div>;
}

function Tags({ p }: { p: PersonPage }) {
  return (
    <>
      <span className="tag auto" title="Kept up to date from LinkedIn">{Icon.keep(10)} Auto</span>{" "}
      {p.signals.some((s) => s.founder) && <FounderTag />} {p.starred && <span className="tag blue">★ Starred</span>}{" "}
      {p.keepEveryDays && <span className="tag">Every {p.keepEveryDays} days</span>}{" "}
      {p.reminder && <span className="tag">Remind {shortDate(p.reminder.dueAt)}</span>}
    </>
  );
}

function Preview({ p }: { p: PersonPage }) {
  const first = firstName(p.name);
  const events = [
    ...p.notes.slice(0, 2).map((n) => ({ key: `n${n.id}`, at: n.createdAt, icon: "note" as const, text: <>You added a note</>, body: n.body })),
    ...p.signals.slice(0, 3).map((s) => ({ key: s.key, at: s.at, icon: "in" as const, text: <>{first} · {SIGNAL_LABEL[s.signal.type]}</>, body: null, signal: s })),
    { key: "imported", at: p.createdAt, icon: "in" as const, text: <>{first} imported via LinkedIn</>, body: null },
  ]
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
    .slice(0, 4);
  return (
    <div className="pp">
      <Link href={`/people/${p.id}`} className="pp-hero">
        <Avatar name={p.name} avatarId={p.avatarId} className="pp-av" glow />
        <div style={{ minWidth: 0 }}>
          <div className="pp-name">{p.name}</div>
          {p.location && <span className="cap">{p.location}</span>}
          <div>
            <Tags p={p} />
          </div>
        </div>
      </Link>
      <Strength p={p} />
      {p.headline && (
        <section>
          <h4 className="cap">Headline</h4>
          <p>{p.headline}</p>
        </section>
      )}
      <section>
        <h4 className="cap">Timeline</h4>
        {events.map((e) => (
          <div className="pp-ev" key={e.key}>
            <span className={`ic ${e.icon === "note" ? "note" : "in"}`}>{e.icon === "note" ? "✎" : "in"}</span>
            <div style={{ minWidth: 0 }}>
              <div>{e.text}</div>
              <div className="cap">{shortDate(e.at)}</div>
              {"signal" in e && e.signal && (
                <div className="pp-diff">
                  <SignalBody signal={e.signal.signal} />
                </div>
              )}
              {e.body && <div className="pp-note">{e.body}</div>}
            </div>
          </div>
        ))}
      </section>
      {p.work.length > 0 && (
        <section>
          <h4 className="cap">Experience</h4>
          {p.work.slice(0, 3).map((w, i) => (
            <div className="xp" key={i}>
              <div>{w.role ?? "Role"}</div>
              <span className="cap">
                {w.company} · {dateRange(w.start_date, w.end_date)}
              </span>
            </div>
          ))}
        </section>
      )}
      <Related p={p} />
      <Properties p={p} />
      <Sources p={p} />
      <Location p={p} />
      <Link className="tlink blue pp-open" href={`/people/${p.id}`}>
        Open full profile →
      </Link>
    </div>
  );
}

function Side({ p }: { p: PersonPage }) {
  return (
    <div className="pp">
      <Strength p={p} />
      <Related p={p} />
      {p.groups.length > 0 && (
        <section>
          <h4 className="cap">Groups</h4>
          <div className="gchips">
            {p.groups.map((g) => (
              <Link key={g.id} href={`/groups/${g.id}`} className="gchip">
                <span className="gdot" style={{ background: GROUP_COLORS[g.color as GroupColor] ?? "#999" }} />
                {g.name}
              </Link>
            ))}
          </div>
        </section>
      )}
      <Properties p={p} />
      <Sources p={p} />
      <Location p={p} />
    </div>
  );
}

function Strength({ p }: { p: PersonPage }) {
  return (
    <section>
      <h4 className="cap">Network strength</h4>
      <StrengthBadge s={p.strength} />
    </section>
  );
}

function Related({ p }: { p: PersonPage }) {
  return (
    <section>
      <h4 className="cap">Related people</h4>
      {p.related.map((r) => (
        <div className="relrow" key={r.id}>
          <Link href={`/people/${r.id}`}>
            <Avatar name={r.name} avatarId={r.avatarId} size={22} />
            <span>{r.name}</span>
          </Link>
          <RemoveRelated contactId={p.id} otherId={r.id} />
        </div>
      ))}
      <AddRelated contactId={p.id} existing={p.related.map((r) => r.id)} />
    </section>
  );
}

// The place on a dark mini map, like Mesh's location card. Drawn from the same world outline as the People map.
function Location({ p }: { p: PersonPage }) {
  if (!p.location) return null;
  const place = placeOf(p.location);
  const pt = place ? project(place.lat, place.lon) : null;
  const zoom = 5;
  const vw = MAP_W / zoom;
  const vh = vw * 0.55;
  const vx = pt ? Math.min(Math.max(pt[0] - vw / 2, 0), MAP_W - vw) : 0;
  const vy = pt ? Math.min(Math.max(pt[1] - vh / 2, 0), MAP_H - vh) : 0;
  return (
    <section className="loc">
      <h4 className="cap">Location</h4>
      <span className="loc-l">
        {Icon.pin(14)}
        <Link href={place ? `/people?tab=map&place=${encodeURIComponent(place.key)}` : "/people?tab=map"}>{p.location}</Link>
      </span>
      {pt && (
        <svg className="minimap" viewBox={`${vx} ${vy} ${vw} ${vh}`} aria-hidden>
          <path d={worldLand()} className="land" />
          <circle cx={pt[0]} cy={pt[1]} r={vw / 90} className="minipin-glow" />
          <circle cx={pt[0]} cy={pt[1]} r={vw / 220} className="minipin" />
        </svg>
      )}
    </section>
  );
}

function Properties({ p }: { p: PersonPage }) {
  return (
    <section>
      <h4 className="cap">Properties</h4>
      <div className="pp-kv">
        <span className="cap">Last updated</span>
        <span>{p.fetchedAt ? agoText(p.fetchedAt) : "not fetched yet"}</span>
        <span className="cap">Added</span>
        <span>{agoText(p.createdAt)}</span>
        {p.recheck && (
          <>
            <span className="cap">Next check</span>
            <span>{p.recheck.dueAt.getTime() <= Date.now() ? "due now" : shortDate(p.recheck.dueAt)}</span>
          </>
        )}
      </div>
    </section>
  );
}

// Mesh writes a sentence about where the relationship shows up; this is the clone's version, from what it knows.
function Sources({ p }: { p: PersonPage }) {
  const first = firstName(p.name);
  const parts: string[] = [];
  if (p.connectedAt) parts.push(`You're connected with ${first} on LinkedIn since ${new Date(p.connectedAt).toLocaleDateString("en-US", { month: "short", year: "numeric" })}.`);
  else if (p.linkedinUrl) parts.push(`${first} was added from LinkedIn.`);
  if (p.notes.length) parts.push(`You've written ${p.notes.length === 1 ? "a note" : `${p.notes.length} notes`} about ${first}.`);
  if (p.signals.length) parts.push(`${p.signals.length === 1 ? "One change" : `${p.signals.length} changes`} spotted on their profile recently.`);
  return (
    <section>
      <h4 className="cap">Sources</h4>
      <p>{parts.join(" ") || "Nothing yet."}</p>
      {p.linkedinUrl && (
        <a className="pp-src" href={p.linkedinUrl} target="_blank" rel="noopener noreferrer">
          <AppMark app="linkedin" size={14} />
          {p.linkedinUrl.replace(/^https:\/\/www\./, "").replace(/\/$/, "")}
        </a>
      )}
    </section>
  );
}
