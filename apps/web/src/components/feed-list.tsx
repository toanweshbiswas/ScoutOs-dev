import Link from "next/link";
import { ClampBody, RowActions, RowLink } from "./client";
import { ReconnectDone } from "./crm-client";
import { Avatar, FounderTag, SignalBody, ago, bucket, firstName, signalMeta } from "./ui";
import type { FeedItem, PersonRef } from "@/lib/feed";

// A "reflect on your relationship with…" card: people whose reconnect rhythm has come due.
export type ReconnectItem = { key: string; kind: "reconnect"; at: Date; done: boolean; people: (PersonRef & { everyDays: number })[] };
export type ListItem = FeedItem | ReconnectItem;

export const itemPerson = (i: ListItem) => (i.kind === "signal" ? i.person.id : i.kind === "reconnect" ? i.key : i.people[0]?.id);

const joinNames = (names: string[]) =>
  names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} ${names.length === 4 ? "other" : "others"}` : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];

// The Home feed's rows, grouped Today / Yesterday / This week…, shared by Home and a group's Highlights.
export function FeedList({ items, sel, previewHref, emptyText, sectionLink }: { items: ListItem[]; sel?: string; previewHref: (id: string) => string; emptyText: string; sectionLink?: React.ReactNode }) {
  if (items.length === 0)
    return (
      <div className="empty">
        <b>Nothing here yet</b>
        {emptyText}
      </div>
    );
  let section = "";
  return (
    <>
      {items.map((it, idx) => {
        const b = bucket(it.at);
        const head =
          b !== section ? (
            <div className="sec" key={`s-${b}`}>
              <span className="cap">{b}</span>
              {idx === 0 && sectionLink}
            </div>
          ) : null;
        section = b;
        if (it.kind === "reconnect") {
          return (
            <div key={it.key}>
              {head}
              <RowLink href={previewHref(it.key)} previewHref={previewHref(it.key)} selected={sel === it.key} className={`row grow${it.done ? " done" : ""}`}>
                <span className="stack" style={{ gridColumn: "1/3" }}>
                  {it.people.map((p) => (
                    <Avatar key={p.id} name={p.name} avatarId={p.avatarId} size={36} />
                  ))}
                </span>
                <span className="end">
                  <span className="ago">{ago(it.at)}</span>
                  <ReconnectDone itemKey={it.key} ids={it.people.map((p) => p.id)} />
                </span>
                <div className="body" style={{ marginTop: 2 }}>
                  Reflect on your relationship with{" "}
                  {it.people.map((p, i) => (
                    <span key={p.id}>
                      {i > 0 && (i === it.people.length - 1 ? ", and " : ", ")}
                      <Link href={`/people/${p.id}`}>
                        <b>{firstName(p.name)}</b>
                      </Link>
                    </span>
                  ))}
                  .
                </div>
              </RowLink>
            </div>
          );
        }
        if (it.kind === "new") {
          const list = joinNames(it.people.map((p) => firstName(p.name)));
          return (
            <div key={it.key}>
              {head}
              <RowLink href={`/people/${it.people[0].id}`} previewHref={previewHref(it.people[0].id)} selected={sel === it.people[0].id} className={`row grow${it.done ? " done" : ""}`}>
                <span className="stack" style={{ gridColumn: "1/3" }}>
                  {it.people.slice(0, 5).map((p) => (
                    <Avatar key={p.id} name={p.name} avatarId={p.avatarId} size={36} />
                  ))}
                </span>
                <span className="end">
                  <span className="ago">{ago(it.at)}</span>
                  <RowActions itemKey={it.key} contactId={null} name={it.people[0].name} />
                </span>
                <div className="body" style={{ marginTop: 2 }}>
                  Say hello to <b>{list}</b>. {it.people.length === 1 ? "You're" : "You're all"} newly connected on LinkedIn.
                </div>
              </RowLink>
            </div>
          );
        }
        return (
          <div key={it.key}>
            {head}
            <RowLink href={`/people/${it.person.id}`} previewHref={previewHref(it.person.id)} selected={sel === it.person.id} className={`row${it.done ? " done" : ""}`}>
              <Avatar name={it.person.name} avatarId={it.person.avatarId} src />
              <div className="who">
                <b>{it.person.name}</b>
                <span className="cap">{signalMeta(it.signal, it.at)}</span>
              </div>
              <span className="end">
                <span className="ago">{ago(it.at)}</span>
                <RowActions itemKey={it.key} contactId={it.person.id} name={it.person.name} />
              </span>
              <ClampBody>
                <SignalBody signal={it.signal} />
                {it.founder && <> <FounderTag /></>}
              </ClampBody>
            </RowLink>
          </div>
        );
      })}
    </>
  );
}
