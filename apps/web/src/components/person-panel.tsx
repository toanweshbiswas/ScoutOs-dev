import { currentUser } from "@/lib/auth";
import { loadPerson } from "@/lib/feed";
import { PersonPanelView } from "./person-view";

// The right-hand panel, as in Mesh. "preview" is what you see when a row is selected (Home, People,
// Notes, Search); "side" sits next to a person's own page and holds the details that aren't on it.
// Server version; the Mac app draws the same panel from its on-device copy (local-person.tsx).
export async function PersonPanel({ id, mode }: { id: string | null | undefined; mode: "preview" | "side" }) {
  if (!id) return <PersonPanelView p={null} mode={mode} />;
  const { userId } = await currentUser();
  return <PersonPanelView p={await loadPerson(userId, id)} mode={mode} />;
}
