import Link from "next/link";
import { CollapseButton } from "@/components/client";
import { PersonRowView } from "@/components/people";
import { Shell } from "@/components/shell";
import { PersonPanel } from "@/components/person-panel";
import { withSel } from "@/lib/urls";
import { currentUser } from "@/lib/auth";
import { loadPeople, searchPeople } from "@/lib/feed";

const TIPS: [string, string][] = [
  ["founder", "People who may be starting something"],
  ["left", "Left a role and haven't joined anywhere"],
  ["headline", "Changed their headline"],
  ["[swiggy zepto]", "Use [ ] to match either word"],
  ["notes", "People you've written a note about"],
  ["-accel", "Put - before a word to exclude it"],
];

export default async function Search({ searchParams }: { searchParams: Promise<{ q?: string; sel?: string }> }) {
  const { userId } = await currentUser();
  const sp = await searchParams;
  const q = (sp.q ?? "").trim();
  const results = q ? searchPeople(await loadPeople(userId), q) : [];
  const sel = sp.sel && results.some((p) => p.id === sp.sel) ? sp.sel : results[0]?.id;
  return (
    <Shell section="search" panel={q ? <PersonPanel id={sel} mode="preview" /> : undefined}>
      <header className="hdr">
        <CollapseButton open />
        <h1>Search</h1>
        <form className="search mq" action="/search">
          <input name="q" type="text" placeholder="Type to search…" autoComplete="off" aria-label="Search people" defaultValue={q} />
        </form>
      </header>
      {!q ? (
        <div className="tips">
          <span className="cap">ⓘ Search tips</span>
          <div className="tipgrid">
            {TIPS.map(([k, d]) => (
              <Link key={k} className="tip" href={`/search?q=${encodeURIComponent(k)}`}>
                <code>{k}</code>
                <span>{d}</span>
              </Link>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div className="sec">
            <span className="cap">
              {results.length} {results.length === 1 ? "result" : "results"} for “{q}”
            </span>
            <Link className="tlink" href="/search">
              Clear
            </Link>
          </div>
          {results.length ? (
            results.map((p) => <PersonRowView key={p.id} p={p} selected={p.id === sel} previewHref={withSel("/search", { q }, p.id)} />)
          ) : (
            <div className="empty">
              <b>No matches</b>Try a company name, a city, or one of the search tips.
            </div>
          )}
        </>
      )}
    </Shell>
  );
}

export const dynamic = "force-dynamic";
