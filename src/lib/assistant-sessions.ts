import "server-only";
import { prisma } from "./db";
import { chat } from "./ai";
import type { AgentCard } from "./agent-types";
import { clipSummary, estTokens, historyBudget, MSG_CLIP, planContext, type HistMsg } from "./context";
import { clip } from "./utils";

/* AI 助手 conversations of the admin, stored on the server (v0.6.0, item 25) */

export type StoredMsg = { id: string; role: "user" | "assistant"; content: string; cards: AgentCard[]; file?: string; at: string };

const parseCards = (s: string): { cards: AgentCard[]; file?: string } => {
  try {
    const v = JSON.parse(s) as unknown;
    if (Array.isArray(v)) return { cards: v as AgentCard[] };
    if (v && typeof v === "object") return { cards: ((v as { cards?: AgentCard[] }).cards ?? []), file: (v as { file?: string }).file };
  } catch {}
  return { cards: [] };
};

export const listSessions = () => prisma.assistantSession.findMany({ orderBy: { updatedAt: "desc" }, take: 100, select: { id: true, title: true, updatedAt: true } });

export async function sessionMessages(id: string): Promise<StoredMsg[] | null> {
  const s = await prisma.assistantSession.findUnique({ where: { id }, include: { messages: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } });
  if (!s) return null;
  return s.messages.map((m) => ({ id: m.id, role: m.role === "user" ? "user" : "assistant", content: m.content, ...parseCards(m.cards), at: m.createdAt.toISOString() }));
}

export async function openSession(id: string | undefined, firstText: string) {
  const s = id ? await prisma.assistantSession.findUnique({ where: { id } }) : null;
  if (s) return s;
  const title = clip(firstText.replace(/\s+/g, " ").trim(), 30) || "新对话";
  return prisma.assistantSession.create({ data: { title } });
}

export async function addMessage(sessionId: string, role: "user" | "assistant", content: string, cards: AgentCard[] = [], file?: string) {
  const m = await prisma.assistantMessage.create({ data: { sessionId, role, content: content.slice(0, 20000), cards: JSON.stringify(file ? { cards, file } : cards) } });
  await prisma.assistantSession.update({ where: { id: sessionId }, data: { updatedAt: new Date() } });
  return m;
}

/** a confirm card was answered: remember its outcome so it renders the same after a reload */
export async function setCardState(sessionId: string, cardId: string, state: "done" | "cancelled") {
  const rows = await prisma.assistantMessage.findMany({ where: { sessionId, cards: { contains: cardId } } });
  for (const r of rows) {
    const p = parseCards(r.cards);
    const cards = p.cards.map((c) => (c.type === "confirm" && c.id === cardId ? { ...c, state } : c));
    await prisma.assistantMessage.update({ where: { id: r.id }, data: { cards: JSON.stringify(p.file ? { cards, file: p.file } : cards) } });
  }
}

/** a short line about the cards of a reply, so the model still knows the ids and what waits for a confirmation */
function cardsNote(cards: AgentCard[]): string {
  const out: string[] = [];
  for (const c of cards) {
    if (c.type === "confirm") out.push(`确认卡片「${c.title}」：${c.state === "done" ? "已执行" : c.state === "cancelled" ? "已取消" : "等待用户确认"}`);
    else if (c.type === "items") {
      const names = [...(c.sites ?? []).map((s) => `站点 ${s.name}#${s.id}`), ...(c.contents ?? []).map((x) => `收藏 ${clip(x.title, 30)}#${x.id}`), ...(c.monitors ?? []).map((m) => `监控 ${m.name}#${m.id}`)];
      if (names.length) out.push(`结果：${names.slice(0, 8).join("、")}${names.length > 8 ? " 等" : ""}`);
    } else if (c.type === "summary") out.push(`摘要卡片：${c.title}（建议作为${c.kind === "site" ? "站点" : "收藏"}）`);
  }
  return out.length ? `\n（${out.join("；")}）` : "";
}

const SUMMARY_PROMPT =
  "你在为书签导航站的 AI 助手压缩较早的对话。把「已有摘要」和「新增对话」合并成一份新的中文摘要（≤600 字），只保留之后可能用到的信息：" +
  "提到的书签 / 分类 / 监控的名称和 id（形如 名称#id）、用户的偏好和要求、做过的修改、仍在等待确认或没做完的操作。不要寒暄，不要编造。直接输出摘要正文。";

/**
 * The history the model sees for one request: [rolling summary] + as many recent turns as fit the
 * budget. Turns that no longer fit are folded into the session's summary by the AI; if that fails they
 * are simply left out (plain truncation).
 */
export async function contextFor(sessionId: string, systemTokens: number, userText: string, budget: number) {
  const s = await prisma.assistantSession.findUnique({ where: { id: sessionId } });
  if (!s) return [];
  const rows = await prisma.assistantMessage.findMany({ where: { sessionId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const from = s.summarizedUpTo ? rows.findIndex((r) => r.id === s.summarizedUpTo) + 1 : 0;
  const hist: HistMsg[] = rows.slice(from).map((r) => ({ id: r.id, role: r.role === "user" ? "user" : "assistant", content: (r.content + (r.role === "assistant" ? cardsNote(parseCards(r.cards).cards) : "")).slice(0, MSG_CLIP) }));
  const summaryCap = Math.max(600, Math.floor(budget * 0.15));
  let summary = s.summary;
  const room = historyBudget(budget, systemTokens + estTokens(userText) + Math.min(estTokens(summary), summaryCap) + 200);
  const { keep, overflow } = planContext(hist, room);
  if (overflow.length) {
    const convo = overflow.map((m) => `${m.role === "user" ? "用户" : "助手"}：${m.content.slice(0, 1500)}`).join("\n");
    const next = await chat(
      [
        { role: "system", content: SUMMARY_PROMPT },
        { role: "user", content: `已有摘要：${summary || "（无）"}\n\n新增对话：\n${convo.slice(-Math.max(4000, room * 2))}` },
      ],
      { maxTokens: 900, timeoutMs: 45_000 },
    ).catch((e) => {
      console.warn("[nocta] assistant summary failed, truncating:", e instanceof Error ? e.message : e);
      return null;
    });
    if (next?.trim()) {
      summary = clipSummary(next.trim(), summaryCap);
      await prisma.assistantSession.update({ where: { id: sessionId }, data: { summary, summarizedUpTo: overflow[overflow.length - 1].id } });
    }
  }
  const out: { role: "system" | "user" | "assistant"; content: string }[] = [];
  if (summary) out.push({ role: "system", content: `较早对话的摘要：\n${clipSummary(summary, summaryCap)}` });
  for (const m of keep) out.push({ role: m.role, content: m.content });
  return out;
}
