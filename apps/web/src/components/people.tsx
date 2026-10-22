import { RowLink } from "./client";
import { RowCheck } from "./crm-client";
import { Avatar, FounderTag, StrengthIcon, ago } from "./ui";
import { lastName as lastW, type PersonRow } from "@/lib/people-model";

// One line in People, groups and Search, like Mesh: select box, name, source, star, strength, photo.
export function PersonRowView({ p, previewHref, selected, extra }: { p: PersonRow; previewHref?: string; selected?: boolean; extra?: React.ReactNode }) {
  return (
    <RowLink href={`/people/${p.id}`} previewHref={previewHref} selected={selected} className="prow">
      <RowCheck id={p.id} />
      <span style={{ minWidth: 0 }}>
        <span className="nm">
          <b>{p.name}</b>
          {p.starred && <span className="star-i" aria-label="Starred">★</span>}
          <span className="s" title="LinkedIn">in</span>
          <StrengthIcon s={p.strength} />
          {p.founder && <FounderTag short />}
        </span>
        <span className="hd" style={{ display: "block" }}>
          {p.headline ?? (p.fetched ? "No headline" : "Profile not fetched yet")}
        </span>
      </span>
      <span className="r">
        {extra}
        {p.lastSignalAt && <span className="ago">{ago(p.lastSignalAt)}</span>}
        <Avatar name={p.name} avatarId={p.avatarId} size={28} />
      </span>
    </RowLink>
  );
}

export type PeopleSort = "last" | "first" | "recent" | "strength" | "changed" | "left"; // "left": Between roles only
export const SORTS: [PeopleSort, string][] = [
  ["last", "Last Name"],
  ["first", "First Name"],
  ["recent", "Recently Added"],
  ["changed", "Recently Changed"],
  ["strength", "Network Strength"],
];
const RANK = { high: 0, medium: 1, low: 2 } as const;

export function sortPeople(list: PersonRow[], by: PeopleSort): PersonRow[] {
  const out = [...list];
  // Ties fall back to the last-name order (stable sort), so every copy of the list agrees.
  if (by === "first") out.sort((a, b) => a.name.localeCompare(b.name));
  else if (by === "recent") out.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  else if (by === "changed") out.sort((a, b) => (b.lastSignalAt?.getTime() ?? 0) - (a.lastSignalAt?.getTime() ?? 0) || lastW(a.name).localeCompare(lastW(b.name)));
  else if (by === "strength") out.sort((a, b) => RANK[a.strength] - RANK[b.strength] || lastW(a.name).localeCompare(lastW(b.name)));
  return out; // "last" is the order loadPeople already returns
}

export const parseSort = (v: string | undefined): PeopleSort => (SORTS.some(([k]) => k === v) ? (v as PeopleSort) : "last");
