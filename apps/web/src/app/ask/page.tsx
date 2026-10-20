import Link from "next/link";
import { CollapseButton } from "@/components/client";
import { AskBox, AskResult } from "@/components/crm-client";
import { Shell } from "@/components/shell";
import { agoText } from "@/components/ui";
import { askHistory } from "@/lib/ask";
import { currentUser } from "@/lib/auth";
import { env } from "@/lib/env";

const EXAMPLES = [
  "Who do I know who works in venture capital?",
  "Founders in Bengaluru",
  "Who has experience with product management?",
  "I'm hosting an event for fintech founders. Who should I invite?",
];

export default async function Ask({ searchParams }: { searchParams: Promise<{ view?: string; h?: string }> }) {
  const sp = await searchParams;
  const { userId } = await currentUser();
  const view = sp.view === "history" ? "history" : "ask";
  const history = view === "history" ? await askHistory(userId) : [];
  const open = history.find((h) => h.id === sp.h);
  return (
    <Shell section="ask">
      <header className="hdr">
        <CollapseButton open />
        <div className="ptabs" role="tablist">
          <Link role="tab" href="/ask" aria-selected={view === "ask"} className="ptab">
            Ask
          </Link>
          <Link role="tab" href="/ask?view=history" aria-selected={view === "history"} className="ptab">
            History
          </Link>
        </div>
      </header>
      {view === "ask" ? (
        <AskBox examples={EXAMPLES} keyed={Boolean(env().ANTHROPIC_API_KEY)} />
      ) : open ? (
        <div style={{ paddingTop: 8 }}>
          <div className="sec">
            <Link className="tlink" href="/ask?view=history">← All questions</Link>
          </div>
          <AskResult q={open.question} a={open.answer} />
        </div>
      ) : history.length === 0 ? (
        <div className="empty">
          <b>No questions yet</b>
          What you ask shows up here so you can come back to the answer.
        </div>
      ) : (
        history.map((h) => (
          <Link key={h.id} href={`/ask?view=history&h=${h.id}`} className="row hist">
            <span className="hist-q">{h.question}</span>
            <span className="ago">{agoText(h.created_at)}</span>
            <span className="hist-a">{h.answer.people.length ? `${h.answer.people.length} people · ` : ""}{h.answer.text}</span>
          </Link>
        ))
      )}
    </Shell>
  );
}

export const dynamic = "force-dynamic";
