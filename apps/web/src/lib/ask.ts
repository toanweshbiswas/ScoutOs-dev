import { db } from "./db";
import { env } from "./env";
import { loadPeople, type PersonRow } from "./feed";

// The Ask page: "who do I know who…" questions over your own contacts. Always retrieves by keywords from
// headlines, roles, skills and locations; with ANTHROPIC_API_KEY set, Claude ranks those candidates and
// writes the answer. Without a key the answer is the keyword ranking, and says so.

export interface AskAnswer {
  mode: "keywords" | "claude";
  text: string;
  people: { id: string; name: string; avatarId: string | null; why: string }[];
}

const STOP = new Set(
  ("who whom whose what which where when why how do does did i me my mine we our you your know knows knew in on at of for to from with " +
    "about into is are was were be been being a an the and or but if then than that this these those there here can could should would " +
    "will shall may might must some any anyone someone somebody people person persons network contacts contact friends friend all " +
    "interested interest interests speak speaks speaking work works working worked help helps time donate invite hosting host event " +
    "events like likes good great best list show find give tell please me? who's whos i'm im based living lives live").split(/\s+/),
);

// A few words people ask with that profiles spell differently.
const EXPAND: Record<string, string[]> = {
  founders: ["founder", "co-founder", "cofounder"],
  founder: ["founder", "co-founder", "cofounder"],
  investors: ["investor", "vc", "venture", "partner", "angel"],
  investor: ["investor", "vc", "venture", "angel"],
  vc: ["vc", "venture capital", "venture"],
  sf: ["san francisco", "bay area"],
  nyc: ["new york"],
  bangalore: ["bangalore", "bengaluru"],
  bengaluru: ["bangalore", "bengaluru"],
  gurgaon: ["gurgaon", "gurugram"],
  "non-profits": ["non-profit", "nonprofit", "ngo", "foundation", "charity"],
  nonprofits: ["non-profit", "nonprofit", "ngo", "foundation", "charity"],
  ai: ["ai", "artificial intelligence", "machine learning", "ml"],
  fintech: ["fintech", "payments", "banking", "lending"],
  french: ["french", "france", "paris"],
  cooking: ["cooking", "chef", "culinary", "food"],
};

export function keywords(q: string): string[][] {
  const words = q.toLowerCase().replace(/[?!.,;:"()]/g, " ").split(/\s+/).filter((w) => w && !STOP.has(w));
  return [...new Set(words)].map((w) => EXPAND[w] ?? [w.replace(/s$/, "").length > 3 ? w.replace(/s$/, "") : w]);
}

function score(p: PersonRow, groups: string[][]): { n: number; hits: string[] } {
  const hits: string[] = [];
  let n = 0;
  for (const g of groups) {
    const hit = g.find((w) => (w.length <= 3 ? new RegExp(`\\b${w.replace(/[^a-z0-9]/g, "")}\\b`).test(p.hay) : p.hay.includes(w)));
    if (!hit) continue;
    hits.push(hit);
    n += 1 + (p.skills.some((s) => s.toLowerCase().includes(hit)) ? 0.5 : 0) + ((p.headline ?? "").toLowerCase().includes(hit) ? 0.5 : 0);
  }
  return { n, hits };
}

const why = (p: PersonRow, hits: string[]) => {
  const head = p.headline ? p.headline.slice(0, 110) : null;
  return [head, hits.length ? `matches ${hits.map((h) => `“${h}”`).join(", ")}` : null].filter(Boolean).join(" · ");
};

export async function ask(userId: string, question: string): Promise<AskAnswer> {
  const q = question.trim().slice(0, 500);
  const people = await loadPeople(userId);
  const groups = keywords(q);
  const ranked = people
    .map((p) => ({ p, ...score(p, groups) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || Number(b.p.fetched) - Number(a.p.fetched));

  const key = env().ANTHROPIC_API_KEY;
  let answer: AskAnswer;
  if (key && ranked.length) {
    answer = await askClaude(key, q, ranked.slice(0, 40).map((x) => x.p)).catch((e) => keywordAnswer(ranked, groups, `Claude didn't answer (${e instanceof Error ? e.message : "error"}), so here are the keyword matches.`));
  } else {
    answer = keywordAnswer(ranked, groups);
  }
  const d = await db();
  await d.query("insert into ask_history (user_id, question, answer) values ($1, $2, $3::jsonb)", [userId, q, JSON.stringify(answer)]);
  return answer;
}

function keywordAnswer(ranked: { p: PersonRow; n: number; hits: string[] }[], groups: string[][], lead?: string): AskAnswer {
  const top = ranked.slice(0, 15);
  const text =
    lead ??
    (groups.length === 0
      ? "Ask about a role, company, skill, place or interest, for example “founders in Bengaluru”."
      : top.length === 0
        ? "Nobody in your contacts mentions that in their headline, roles, skills or location yet. More full profiles arrive as the sync continues."
        : `${ranked.length === 1 ? "One person matches" : `${ranked.length.toLocaleString()} people match`} on their headline, roles, skills or location${ranked.length > top.length ? `; here are the ${top.length} closest` : ""}.`);
  return { mode: "keywords", text, people: top.map(({ p, hits }) => ({ id: p.id, name: p.name, avatarId: p.avatarId, why: why(p, hits) })) };
}

async function askClaude(key: string, q: string, candidates: PersonRow[]): Promise<AskAnswer> {
  const list = candidates
    .map((p, i) => `[${i}] ${p.name} | ${p.headline ?? ""} | ${p.location ?? ""} | skills: ${p.skills.slice(0, 12).join(", ")}`)
    .join("\n");
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    signal: AbortSignal.timeout(45_000),
    body: JSON.stringify({
      model: env().ASK_MODEL,
      max_tokens: 1200,
      system:
        "You help someone search their own professional network. Use only the candidate list. Reply with JSON only: " +
        '{"answer": "<two or three sentences>", "people": [{"i": <index>, "why": "<one short reason>"}]} with at most 10 people, best first. ' +
        "If nobody fits, say so and return an empty list.",
      messages: [{ role: "user", content: `Question: ${q}\n\nCandidates:\n${list}` }],
    }),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const body = (await r.json()) as { content?: { type: string; text?: string }[] };
  const raw = body.content?.find((c) => c.type === "text")?.text ?? "";
  const json = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { answer: string; people: { i: number; why: string }[] };
  return {
    mode: "claude",
    text: String(json.answer ?? "").slice(0, 1200),
    people: (json.people ?? [])
      .filter((x) => Number.isInteger(x.i) && candidates[x.i])
      .slice(0, 10)
      .map((x) => ({ id: candidates[x.i].id, name: candidates[x.i].name, avatarId: candidates[x.i].avatarId, why: String(x.why ?? "").slice(0, 200) })),
  };
}

export async function askHistory(userId: string) {
  const d = await db();
  return d.query<{ id: string; question: string; answer: AskAnswer; created_at: Date }>(
    "select id, question, answer, created_at from ask_history where user_id = $1 order by created_at desc limit 50",
    [userId],
  );
}
