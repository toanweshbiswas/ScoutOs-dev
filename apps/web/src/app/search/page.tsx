import { SearchMain, searchModel } from "@/components/lists-view";
import { PersonPanel } from "@/components/person-panel";
import { Shell } from "@/components/shell";
import { currentUser } from "@/lib/auth";
import { loadPeople } from "@/lib/feed";

export default async function Search({ searchParams }: { searchParams: Promise<{ q?: string; sel?: string}> }) {
  const sp = await searchParams;
  const { userId } = await currentUser();
  const q = (sp.q ?? "").trim();
  const { results, sel } = searchModel(q ? await loadPeople(userId) : [], q, sp.sel);
  return (
    <Shell section="search" panel={q ? <PersonPanel id={sel} mode="preview" /> : undefined}>
      <SearchMain q={q} results={results} sel={sel} />
    </Shell>
  );
}

export const dynamic = "force-dynamic";
