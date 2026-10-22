import { notFound, redirect } from "next/navigation";
import { AutoRefresh } from "@/components/forms";
import { Shell } from "@/components/shell";
import { PersonPanel } from "@/components/person-panel";
import { PersonMain } from "@/components/person-view";
import { LocalPersonMain, LocalPersonPanel } from "@/components/local-person";
import { localPersonOpts, readsLocally } from "@/lib/mac-app";
import { currentUser } from "@/lib/auth";
import { prioritizeIfPending, queuePosition } from "@/lib/contacts";
import { loadPerson } from "@/lib/feed";

export default async function Person({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; compose?: string; remind?: string; source?: string }> }) {
  const { userId } = await currentUser();
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  // Opening someone whose full profile hasn't been fetched moves them to the front of the queue.
  await prioritizeIfPending(userId, id);
  // In the Mac app the page and panel are drawn from the on-device copy; the server only sends the frame.
  if (await readsLocally(sp.source)) {
    const opts = localPersonOpts();
    return (
      <Shell section="people" panel={<LocalPersonPanel id={id} mode="side" opts={opts} />}>
        <LocalPersonMain id={id} tab={sp.tab === "about" ? "about" : "timeline"} compose={Boolean(sp.compose)} remind={Boolean(sp.remind)} opts={opts} />
      </Shell>
    );
  }
  const p = await loadPerson(userId, id);
  if (!p) notFound();
  // Merged into someone else (Duplicates): their page is the one to show.
  if (p.mergedInto) redirect(`/people/${p.mergedInto}`);
  const tab = sp.tab === "about" ? "about" : "timeline";
  const pending = p.job?.status === "queued" || p.job?.status === "leased";
  const ahead = p.job?.status === "queued" ? await queuePosition(userId, id) : null;

  return (
    <Shell section="people" panel={<PersonPanel id={p.id} mode="side" />}>
      <AutoRefresh active={pending} everyMs={5000} />
      <PersonMain p={p} ahead={ahead} tab={tab} compose={Boolean(sp.compose)} remind={Boolean(sp.remind)} />
    </Shell>
  );
}

export const dynamic = "force-dynamic";
