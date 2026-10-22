import { notFound } from "next/navigation";
import { GroupMain, GroupSettings, groupModel } from "@/components/lists-view";
import { PersonPanel } from "@/components/person-panel";
import { Shell } from "@/components/shell";
import { currentUser } from "@/lib/auth";
import { groupMemberIds, loadGroups } from "@/lib/crm";
import { loadFeed, loadPeople } from "@/lib/feed";

// One group, like Mesh: its people (or, on Highlights, the feed for just them) with the selected person on
// the right. Your own groups also get a name you can edit, a color and a reconnect rhythm.
export default async function GroupPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ view?: string; sel?: string; sort?: string; edit?: string}>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const { userId } = await currentUser();
  const [people, groups] = await Promise.all([loadPeople(userId), loadGroups(userId)]);
  const own = groups.some((g) => g.id === id);
  const m = groupModel({
    id,
    people,
    groups,
    memberIds: own ? await groupMemberIds(userId, id) : undefined,
    feed: sp.view === "highlights" ? await loadFeed(userId) : [],
    ...sp,
  });
  if (!m) notFound();
  return (
    <Shell section="group" group={id} panel={m.editing && m.group ? <GroupSettings g={m.group} /> : <PersonPanel id={m.sel} mode="preview" />}>
      <GroupMain m={m} />
    </Shell>
  );
}

export const dynamic = "force-dynamic";
