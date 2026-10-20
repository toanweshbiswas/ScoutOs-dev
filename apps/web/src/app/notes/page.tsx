import { CollapseButton, RowLink } from "@/components/client";
import { PersonPanel } from "@/components/person-panel";
import { Shell } from "@/components/shell";
import { Avatar, ago } from "@/components/ui";
import { currentUser } from "@/lib/auth";
import { loadNotes } from "@/lib/feed";
import { withSel } from "@/lib/urls";

export default async function Notes({ searchParams }: { searchParams: Promise<{ sel?: string }> }) {
  const { userId } = await currentUser();
  const sp = await searchParams;
  const notes = await loadNotes(userId);
  const sel = sp.sel && notes.some((n) => n.id === sp.sel) ? sp.sel : notes[0]?.id;
  const selected = notes.find((n) => n.id === sel);
  return (
    <Shell section="notes" panel={selected ? <PersonPanel id={selected.person.id} mode="preview" /> : undefined}>
      <header className="hdr">
        <CollapseButton open />
        <h1>Notes</h1>
      </header>
      <div className="sec">
        <span className="cap">
          {notes.length} {notes.length === 1 ? "note" : "notes"}
        </span>
      </div>
      {notes.length === 0 ? (
        <div className="empty">
          <b>No notes yet</b>Open someone&apos;s page and write in the box at the top of their timeline. Notes show up here too.
        </div>
      ) : (
        notes.map((n) => (
          <RowLink key={n.id} href={`/people/${n.person.id}`} previewHref={withSel("/notes", {}, n.id)} selected={n.id === sel} className="prow note-row">
            <Avatar name={n.person.name} avatarId={n.person.avatarId} size={22} />
            <span style={{ minWidth: 0 }}>
              <span className="nm">
                <b>{n.person.name}</b>
              </span>
              <span className="hd" style={{ display: "block" }}>
                {n.body.replace(/\s+/g, " ")}
              </span>
            </span>
            <span className="ago">{ago(n.createdAt)}</span>
          </RowLink>
        ))
      )}
    </Shell>
  );
}

export const dynamic = "force-dynamic";
