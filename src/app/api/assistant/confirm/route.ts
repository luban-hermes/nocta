import { requireAdmin } from "@/lib/auth";
import { body, fail, json } from "@/lib/http";
import { commit, takePending } from "@/lib/agent/tools";
import type { AgentReply } from "@/lib/agent-types";
import { addMessage, setCardState } from "@/lib/assistant-sessions";

/** the user answered a confirm card in the AI 助手: run (or drop) the prepared action */
export async function POST(req: Request) {
  const deny = await requireAdmin();
  if (deny) return deny;
  const b = await body<{ id?: string; approve?: boolean; ai?: boolean; sessionId?: string }>(req);
  const sid = typeof b.sessionId === "string" ? b.sessionId : "";
  const p = takePending(String(b.id ?? ""));
  // v0.6.0: the card's outcome (and the answer) are stored with the conversation, so a reload shows the same
  const remember = async (state: "done" | "cancelled", r?: AgentReply) => {
    if (!sid) return;
    await setCardState(sid, String(b.id ?? ""), state).catch(() => {});
    if (r && (state === "done" || r.cards.length)) await addMessage(sid, "assistant", r.reply, r.cards).catch(() => {});
  };
  if (!p) {
    await remember("cancelled");
    return fail("这个操作已过期，请重新说一次", 410);
  }
  if (!b.approve) {
    await remember("cancelled");
    return json({ reply: "已取消", cards: [], effects: [], mode: "rules" } satisfies AgentReply);
  }
  try {
    const o = await commit(p.action, p.payload, { ai: !!b.ai });
    const err = (o.result as { error?: string } | null)?.error;
    const r: AgentReply = { reply: err ?? o.text ?? "已完成", cards: o.cards ?? [], effects: o.effects ?? [], mode: "rules" };
    await remember("done", r);
    return json(r);
  } catch (e) {
    return fail(e instanceof Error ? e.message : "操作失败", 500);
  }
}
