/**
 * AI 助手 context budget (v0.6.0, item 25). Pure functions — unit-tested in tests/context.test.ts.
 * Token estimate: CJK ≈ 1 token per char, everything else ≈ 4 chars per token (+ a few per message).
 */
const CJK = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/g;

export function estTokens(s: string): number {
  if (!s) return 0;
  const cjk = s.match(CJK)?.length ?? 0;
  return cjk + Math.ceil((s.length - cjk) / 4);
}

export interface HistMsg { id: string; role: "user" | "assistant"; content: string }
export const MSG_OVERHEAD = 4;
/** one stored message never takes more than this many characters of the window */
export const MSG_CLIP = 4000;
export const msgTokens = (m: HistMsg) => estTokens(m.content.slice(0, MSG_CLIP)) + MSG_OVERHEAD;

/** what is left for history: budget − system − summary − the new message − reserve for the reply and tool results */
export function historyBudget(budget: number, fixedTokens: number) {
  const reserve = Math.max(2000, Math.floor(budget * 0.3));
  return Math.max(0, budget - fixedTokens - reserve);
}

/**
 * Keep the newest messages that fit in `room`; everything older is `overflow` (to be summarised).
 * When something overflows, fold a little more (down to ~60 % of the room) so the summariser is not
 * called again on the very next turn.
 */
export function planContext(msgs: HistMsg[], room: number): { keep: HistMsg[]; overflow: HistMsg[] } {
  let used = 0;
  let i = msgs.length;
  while (i > 0 && used + msgTokens(msgs[i - 1]) <= room) used += msgTokens(msgs[--i]);
  if (i === 0) return { keep: msgs, overflow: [] };
  const target = Math.floor(room * 0.6);
  while (i < msgs.length - 1 && used > target) used -= msgTokens(msgs[i++]);
  // never start the kept window with an assistant reply to a question that was folded away
  while (i < msgs.length - 1 && msgs[i].role === "assistant") i++;
  return { keep: msgs.slice(i), overflow: msgs.slice(0, i) };
}

/** plain-truncation fallback for a summary that could not be produced by the AI */
export function clipSummary(s: string, maxTokens: number) {
  if (estTokens(s) <= maxTokens) return s;
  let lo = 0, hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (estTokens(s.slice(s.length - mid)) <= maxTokens) lo = mid;
    else hi = mid - 1;
  }
  return "…" + s.slice(s.length - lo);
}
