import { NotesMain, notesSel } from "@/components/lists-view";
import { PersonPanel } from "@/components/person-panel";
import { Shell } from "@/components/shell";
import { currentUser } from "@/lib/auth";
import { loadNotes } from "@/lib/feed";

export default async function Notes({ searchParams }: { searchParams: Promise<{ sel?: string}> }) {
  const sp = await searchParams;
  const { userId } = await currentUser();
  const notes = await loadNotes(userId);
  const selected = notesSel(notes, sp.sel);
  return (
    <Shell section="notes" panel={selected ? <PersonPanel id={selected.person.id} mode="preview" /> : undefined}>
      <NotesMain notes={notes} sel={selected?.id} />
    </Shell>
  );
}

export const dynamic = "force-dynamic";
