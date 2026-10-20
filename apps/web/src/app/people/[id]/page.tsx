import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { FieldName } from "@mesh/core";
import { SIGNAL_LABEL } from "@mesh/core";
import { refreshContact, removeNote, saveOverride } from "../../actions";
import { Composer, EscBack, PersonActions } from "@/components/client";
import { AutoRefresh, OverrideForm } from "@/components/forms";
import { Shell } from "@/components/shell";
import { PersonPanel } from "@/components/person-panel";
import { Avatar, FounderTag, Icon, SignalBody, SourceChip, ago, dateRange, firstName, shortDate } from "@/components/ui";
import { currentUser } from "@/lib/auth";
import { prioritizeIfPending, queuePosition } from "@/lib/contacts";
import { loadPerson } from "@/lib/feed";

export default async function Person({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; compose?: string; remind?: string }> }) {
  const { userId } = await currentUser();
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  // Opening someone whose full profile hasn't been fetched moves them to the front of the queue.
  await prioritizeIfPending(userId, id);
  const p = await loadPerson(userId, id);
  if (!p) notFound();
  // Merged into someone else (Duplicates): their page is the one to show.
  if (p.mergedInto) redirect(`/people/${p.mergedInto}`);
  const tab = sp.tab === "about" ? "about" : "timeline";
  const pending = p.job?.status === "queued" || p.job?.status === "leased";
  const ahead = p.job?.status === "queued" ? await queuePosition(userId, id) : null;
  const founder = p.signals.some((s) => s.founder);
  const first = firstName(p.name);

  return (
    <Shell section="people" panel={<PersonPanel id={p.id} mode="side" />}>
      <AutoRefresh active={pending} everyMs={5000} />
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
          {founder && <FounderTag />} {p.starred && <span className="tag blue">★ Starred</span>}{" "}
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
          <Composer contactId={p.id} autoFocus={Boolean(sp.compose)} remindFirst={Boolean(sp.remind)} />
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
                    <form action={removeNote.bind(null, e.id)} style={{ display: "inline" }}>
                      <button className="del-note" title="Delete note">Delete</button>
                    </form>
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
    </Shell>
  );
}

type TimelineEvent =
  | { kind: "note"; key: string; at: Date; id: string; body: string }
  | { kind: "signal"; key: string; at: Date; signal: NonNullable<Awaited<ReturnType<typeof loadPerson>>>["signals"][number] }
  | { kind: "info"; key: string; at: Date; text: string };

function timeline(p: NonNullable<Awaited<ReturnType<typeof loadPerson>>>): TimelineEvent[] {
  const first = firstName(p.name);
  const ev: TimelineEvent[] = [
    ...p.notes.map((n) => ({ kind: "note" as const, key: `n${n.id}`, at: n.createdAt, id: n.id, body: n.body })),
    ...p.signals.map((s) => ({ kind: "signal" as const, key: s.key, at: s.at, signal: s })),
    { kind: "info", key: "imported", at: p.createdAt, text: `${first} imported via LinkedIn` },
  ];
  if (p.connectedAt) ev.push({ kind: "info", key: "connected", at: p.connectedAt, text: `You connected with ${first} on LinkedIn` });
  return ev.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}

export const dynamic = "force-dynamic";
