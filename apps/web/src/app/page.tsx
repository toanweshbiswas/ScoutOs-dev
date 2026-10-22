import { HomeMain, ReconnectPanel, homeModel } from "@/components/home-view";
import { Shell } from "@/components/shell";
import { PersonPanel } from "@/components/person-panel";
import { currentUser } from "@/lib/auth";
import { loadReconnects } from "@/lib/crm";
import { db } from "@/lib/db";
import { loadFeed, loadRunPanel } from "@/lib/feed";
import { dayKey } from "@/lib/time";

export default async function Home({ searchParams }: { searchParams: Promise<{ filter?: string; sel?: string }> }) {
  const sp = await searchParams;
  const { userId } = await currentUser();
  const [all, run, due] = await Promise.all([loadFeed(userId), loadRunPanel(userId), loadReconnects(userId)]);
  const doneKeys = due.length
    ? new Set((await (await db()).query<{ key: string }>("select key from feed_item_state where user_id = $1 and key like 'r:%'", [userId])).map((r) => r.key))
    : new Set<string>();
  const m = homeModel({ all, due, doneKeys, today: dayKey(run.timeZone), run, filter: sp.filter, sel: sp.sel });
  return (
    <Shell section="home" panel={m.selReconnect ? <ReconnectPanel item={m.selReconnect} /> : <PersonPanel id={m.sel} mode="preview" />}>
      <HomeMain m={m} />
    </Shell>
  );
}

export const dynamic = "force-dynamic";
