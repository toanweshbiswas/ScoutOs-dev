import Link from "./nav";
import { displayZone } from "@/lib/display-zone";
import type { FieldName } from "@mesh/core";
import { SIGNAL_LABEL } from "@mesh/core";
import { refreshContact, saveOverride } from "@/app/actions";
import { Composer, DeleteNote, EscBack, PersonActions } from "./client";
import { OverrideForm } from "./forms";
import { AddRelated, RemoveRelated } from "./crm-client";
import { AppMark, Avatar, FounderTag, Icon, SignalBody, SourceChip, StrengthBadge, ago, agoText, dateRange, firstName, monthYear, shortDate } from "./ui";
import { betweenRoles, detectInstitutes } from "@mesh/core";
import { GROUP_COLORS, type GroupColor } from "@/lib/people-model";
import type { PersonPage } from "@/lib/person-model";
import { MAP_H, MAP_W, placeOf, project, worldLand } from "@/lib/geo";

// How a person looks: their own page (PersonMain) and the right-hand panel (PersonPanelView). Drawing only, from a
// PersonPage, so the server (person-panel.tsx, app/people/[id]/page.tsx) and the Mac app's on-device copy
// (local-person.tsx) show exactly the same thing.

export function PersonPanelView({ p, mode }: { p: PersonPage | null; mode: "preview" | "side" }) {
  if (!p) return <EmptyPanel />;
  return mode === "preview" ? <Preview p={p} /> : <Side p={p} />;
}

// The person's own page, below the app's frame. `ahead` is their place in the LinkedIn fetch queue, if queued.
export function PersonMain({ p, ahead, tab, compose, remind }: { p: PersonPage; ahead: number | null; tab: "timeline" | "about"; compose?: boolean; remind?: boolean }) {
  const pending = p.job?.status === "queued" || p.job?.status === "leased";
  const founder = p.signals.some((s) => s.founder);
  // Every role on a complete profile has ended, nothing new listed (@mesh/core betweenRoles).
  const between = p.fetchedAt && !p.partial ? betweenRoles(p.work, p.headline) : null;
  // Elite institutes named in the headline or education (@mesh/core detectInstitutes).
  const alumni = detectInstitutes(p.headline, ...p.education.map((e) => e.school));
  const first = firstName(p.name);
  return (
    <>
      <EscBack href="/people" />
      <header className="hdr ph">
        <Link className="ib" href="/people" aria-label="Back" title="Back">
          {Icon.back()}
        </Link>
        <PersonActions
          id={p.id}
          name={p.name}
          starred={p.starred}
          keep={p.keepEveryDays}
          reminder={p.reminder ? shortDate(p.reminder.dueAt) : null}
          linkedinUrl={p.linkedinUrl}
        />
      </header>

      <div className="hero">
        <Avatar name={p.name} avatarId={p.avatarId} className="bigav" glow />
        <div>
          <h1>{p.name}</h1>
          {p.location && <span className="cap">{p.location}</span>}
          <span className="tag auto" title="Kept up to date from LinkedIn">{Icon.keep(10)} Auto</span>{" "}
          {p.archived && <span className="tag">Archived</span>}{" "}
          {alumni.length > 0 && <span className="tag" title={alumni.join(", ")}>🎓 {alumni[0]}{alumni.length > 1 ? ` +${alumni.length - 1}` : ""}</span>}{" "}
          {founder && <FounderTag />} {between && (
            <span className="tag" title={`Left ${between.company}${between.end ? ` · ${monthYear(between.end)}` : ""}; ${between.onBreak ? "on a career break" : "nothing new listed"}`}>
              Between roles
            </span>
          )}{" "}
          {p.starred && <span className="tag blue">★ Starred</span>}{" "}
          {p.keepEveryDays && <span className="tag blue">Every {p.keepEveryDays} days</span>}{" "}
          {p.reminder && <span className="tag">Remind {shortDate(p.reminder.dueAt)}</span>}
        </div>
      </div>

      <div className="tabs" role="tablist">
        <Link role="tab" href={`/people/${p.id}`} aria-selected={tab === "timeline"}>
          Timeline
        </Link>
        <Link role="tab" href={`/people/${p.id}?tab=about`} aria-selected={tab === "about"}>
          About
        </Link>
        <span className="tf cap">
          {pending ? (
            <span className="warnc">{p.job?.status === "leased" ? "Fetching from LinkedIn…" : ahead ? `Fetch queued · ${ahead} ahead` : "Fetching next…"}</span>
          ) : (
            <form action={refreshContact.bind(null, p.id)}>
              <button className="tlink" title="Fetch this profile from LinkedIn again">
                {Icon.refresh(12)} {p.fetchedAt ? `Updated ${ago(p.fetchedAt)} ago` : "Fetch from LinkedIn"}
                {p.recheck && ` · next check ${p.recheck.dueAt.getTime() <= Date.now() ? "due now" : shortDate(p.recheck.dueAt)}`}
              </button>
            </form>
          )}
        </span>
      </div>

      {tab === "timeline" ? (
        <div className="tl">
          <Composer contactId={p.id} autoFocus={Boolean(compose)} remindFirst={Boolean(remind)} />
          <div className="events">
            {p.reminder && (
              <div className="ev">
                <span className="ic rem">{Icon.remind(11)}</span>
                <span className="t">
                  Reminder to check in with <b>{first}</b>
                </span>
                <span className="d">{shortDate(p.reminder.dueAt)}</span>
              </div>
            )}
            {timeline(p).map((e) =>
              e.kind === "note" ? (
                <div className="ev" key={e.key}>
                  <span className="ic note">{Icon.note(11)}</span>
                  <span className="t">
                    You added a note
                    <DeleteNote id={e.id} />
                  </span>
                  <span className="d">{shortDate(e.at)}</span>
                  <div className="note-text">{e.body}</div>
                </div>
              ) : e.kind === "signal" ? (
                <div className="ev" key={e.key}>
                  <span className="ic in">in</span>
                  <span className="t">
                    <b>{first}</b> · <u>{SIGNAL_LABEL[e.signal.signal.type]}</u>
                    {e.signal.founder && <> <FounderTag short /></>}
                  </span>
                  <span className="d">{shortDate(e.at)}</span>
                  <div className="diff">
                    <SignalBody signal={e.signal.signal} />
                  </div>
                </div>
              ) : (
                <div className="ev" key={e.key}>
                  <span className="ic in">in</span>
                  <span className="t">{e.text}</span>
                  <span className="d">{shortDate(e.at)}</span>
                </div>
              ),
            )}
          </div>
        </div>
      ) : (
        <div className="about">
          {p.bio && (
            <>
              <h3 className="cap">Bio</h3>
              <p style={{ whiteSpace: "pre-wrap" }}>{p.bio}</p>
            </>
          )}
          <h3 className="cap">Headline</h3>
          <p style={{ color: "var(--fg-2)" }}>{p.headline ?? (p.fetchedAt ? "No headline" : "Not fetched yet")}</p>
          {p.linkedinUrl && (
            <>
              <h3 className="cap">Social</h3>
              <div className="social">
                <a href={p.linkedinUrl} target="_blank" rel="noopener noreferrer" aria-label="LinkedIn profile">
                  in
                </a>
              </div>
            </>
          )}
          {p.signals.length > 0 && (
            <>
              <h3 className="cap">Highlights</h3>
              {p.signals.map((s) => (
                <div className="hl" key={s.key}>
                  <span className="cap">{SIGNAL_LABEL[s.signal.type]} • via LinkedIn</span>
                  <span className="ago">{ago(s.at)}</span>
                  <div className="diff">
                    <SignalBody signal={s.signal} />
                  </div>
                </div>
              ))}
            </>
          )}
          <h3 className="cap">Experience</h3>
          {p.work.length ? (
            p.work.map((w, i) => (
              <div className="xp" key={i}>
                <div>{w.role ?? "Role"}</div>
                <span className="cap">
                  {w.company} · {dateRange(w.start_date, w.end_date)}
                </span>
                {w.description && <div className="small muted" style={{ marginTop: 4, whiteSpace: "pre-wrap" }}>{w.description}</div>}
              </div>
            ))
          ) : (
            <p className="muted">{pending ? "Arrives with the next LinkedIn fetch." : p.fetchedAt && !p.partial ? "No experience listed on LinkedIn." : "Not fetched yet."}</p>
          )}
          <h3 className="cap">Education</h3>
          {p.education.length ? (
            p.education.map((e, i) => (
              <div className="xp" key={i}>
                <div>{e.school}</div>
                <span className="cap">{[e.degree, e.start_date && dateRange(e.start_date, e.end_date)].filter(Boolean).join(" · ")}</span>
              </div>
            ))
          ) : (
            <p className="muted">{pending ? "Arrives with the next LinkedIn fetch." : p.fetchedAt && !p.partial ? "No education listed on LinkedIn." : "Not fetched yet."}</p>
          )}
          {p.skills.length > 0 && (
            <>
              <h3 className="cap">Interests</h3>
              <div className="chips">
                {p.skills.map((s) => (
                  <Link key={s} className="chip" href={`/search?q=${encodeURIComponent(`"${s.toLowerCase()}"`)}`}>
                    {s}
                  </Link>
                ))}
              </div>
            </>
          )}
          <h3 className="cap">Profile data</h3>
          {(["first_name", "last_name", "headline", "location", "bio"] as FieldName[]).map((f) => {
            const value = f === "first_name" ? p.name.split(" ")[0] : f === "last_name" ? p.name.split(" ").slice(1).join(" ") : f === "headline" ? p.headline : f === "location" ? p.location : p.bio;
            return (
              <div className="xp editable" key={f}>
                <span className="cap">{f.replace("_", " ")}</span>
                <div>
                  {value || <span className="muted">—</span>}
                  <SourceChip source={p.fieldSources[f]} />
                  <span className="editbtn">
                    <OverrideForm action={saveOverride.bind(null, p.id, f)} current={value ?? ""} hasOverride={p.fieldSources[f] === "manual"} />
                  </span>
                </div>
              </div>
            );
          })}
          <p className="small muted" style={{ marginTop: 12 }}>
            Your edits always win over LinkedIn. {p.partial && "Some sections didn't load on the last fetch; they're retried automatically."}
          </p>
        </div>
      )}
    </>
  );
}

type TimelineEvent =
  | { kind: "note"; key: string; at: Date; id: string; body: string }
  | { kind: "signal"; key: string; at: Date; signal: PersonPage["signals"][number] }
  | { kind: "info"; key: string; at: Date; text: string };

function timeline(p: PersonPage): TimelineEvent[] {
  const first = firstName(p.name);
  const ev: TimelineEvent[] = [
    ...p.notes.map((n) => ({ kind: "note" as const, key: `n${n.id}`, at: n.createdAt, id: n.id, body: n.body })),
    ...p.signals.map((s) => ({ kind: "signal" as const, key: s.key, at: s.at, signal: s })),
    { kind: "info", key: "imported", at: p.createdAt, text: `${first} imported via LinkedIn` },
  ];
  if (p.connectedAt) ev.push({ kind: "info", key: "connected", at: p.connectedAt, text: `You connected with ${first} on LinkedIn` });
  return ev.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}


export function EmptyPanel() {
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
  if (p.connectedAt) parts.push(`You're connected with ${first} on LinkedIn since ${new Date(p.connectedAt).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: displayZone() })}.`);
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
