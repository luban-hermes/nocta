import { requireAdmin } from "@/lib/auth";
import { body, fail, json } from "@/lib/http";
import { commit, takePending } from "@/lib/agent/tools";
import type { AgentReply } from "@/lib/agent-types";

/** the user answered a confirm card in the AI 助手: run (or drop) the prepared action */
export async function POST(req: Request) {
  const deny = await requireAdmin();
  if (deny) return deny;
  const b = await body<{ id?: string; approve?: boolean; ai?: boolean }>(req);
  const p = takePending(String(b.id ?? ""));
  if (!p) return fail("这个操作已过期，请重新说一次", 410);
  if (!b.approve) return json({ reply: "已取消", cards: [], effects: [], mode: "rules" } satisfies AgentReply);
  try {
    const o = await commit(p.action, p.payload, { ai: !!b.ai });
    const err = (o.result as { error?: string } | null)?.error;
    return json({ reply: err ?? o.text ?? "已完成", cards: o.cards ?? [], effects: o.effects ?? [], mode: "rules" } satisfies AgentReply);
  } catch (e) {
    return fail(e instanceof Error ? e.message : "操作失败", 500);
  }
}
