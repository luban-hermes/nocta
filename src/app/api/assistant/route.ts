import { canView, isAdmin } from "@/lib/auth";
import { chatRaw, chatTools, toolsUnsupported, type ChatMsg } from "@/lib/ai";
import { getSettings } from "@/lib/settings";
import { body, fail, json } from "@/lib/http";
import { parseSsh } from "@/lib/monitor";
import { normalizeUrl } from "@/lib/utils";
import { loadCategories } from "@/lib/data";
import { prisma } from "@/lib/db";
import { runTool, TOOLS, toolDefs, type Ctx, type Out } from "@/lib/agent/tools";
import type { AgentCard, AgentEffect, AgentReply } from "@/lib/agent-types";
import { addMessage, contextFor, openSession } from "@/lib/assistant-sessions";
import { estTokens } from "@/lib/context";

/*
 * AI 助手 (v0.5.0): a tool-calling agent over the whole app (see lib/agent/tools.ts).
 *  - providers with OpenAI-style function calling: `tools` + up to 6 steps;
 *  - providers without it: the same tools described in the prompt, one JSON object per step ({"tool","args"} / {"reply"});
 *  - no AI (or a visitor, who never spends tokens): the built-in rules (URL → 站点 / 内容, SSH → 服务器监控,
 *    API / health → HTTP 监控, keywords → search, plus 导出 / 备份 / 书签小工具 / an attached file → 导入).
 * Destructive and bulk tools only prepare a confirm card; /api/assistant/confirm executes them.
 */

type Hist = { role: "user" | "assistant"; content: string };
const MAX_STEPS = 6;

const URL_RE = /(https?:\/\/[^\s"'<>，。]+)|((?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/[^\s"'<>，。]*)?)/i;
const MONITOR_WORDS = /(监控|监测|盯着|探活|心跳|可用性|健康检查|monitor|uptime|ping)/i;
const MONITOR_PATH = /(\/api(\/|$)|\/(health|healthz|status|ping|ready|live)(\.json)?\/?$|\/v\d+\/)/i; // v0.6.0: x.com/…/status/123 is a post, not a health check

/** strip conversational filler so "帮我找一下开发相关的网站" searches for "开发" */
function searchTerms(t: string) {
  return t
    .replace(/^(请|帮我|麻烦|给我|我想|我要)+\s*/, "")
    .replace(/^(搜索|搜一下|搜|查找|查一下|查|找一下|找找|找|看看|列出|显示|search|find|show)\s*/i, "")
    .replace(/^(一下|所有|全部|我的|有没有|有哪些)+\s*/, "")
    .replace(/\s*(相关|有关|类|方面)?的?(网站|站点|网址|内容|文章|收藏|书签|视频|仓库|监控|服务器|记录|东西)?\s*(吗|呢|吧)?[?？。!！]*$/i, "")
    .trim();
}

/** the rules: one tool call decided without a model (also used for unambiguous inputs when AI is on) */
function rulePlan(text: string, hasFile: boolean): { tool: string; args: Record<string, unknown> } | null {
  const t = text.trim();
  if (hasFile && (/导入|import/i.test(t) || t.length < 30)) return { tool: "import_bookmarks", args: {} };
  if (/^ssh\s/i.test(t) || /^[\w.-]+@[\w.-]+(:\d+)?$/.test(t) || /(服务器|server).*@/i.test(t)) {
    const p = parseSsh(t);
    if (p) return { tool: "add_monitor", args: { kind: "server", ssh: `ssh ${p.user}@${p.host} -p ${p.port}` } };
  }
  const ipOnly = t.match(/(?:服务器|server|主机)\D*(\d{1,3}(?:\.\d{1,3}){3})(?::(\d+))?/i);
  if (ipOnly) return { tool: "add_monitor", args: { kind: "server", ssh: `root@${ipOnly[1]}:${ipOnly[2] ?? 22}` } };
  const m = t.match(URL_RE);
  if (m) {
    const u = normalizeUrl(m[0].replace(/[),.;!?]+$/, ""));
    if (u) {
      const sec = t.match(/(\d+)\s*(秒|s\b|sec)/i);
      const min = t.match(/(\d+)\s*(分钟|min)/i);
      const interval = sec ? Number(sec[1]) : min ? Number(min[1]) * 60 : undefined;
      if (MONITOR_WORDS.test(t) || MONITOR_PATH.test(u.pathname) || /^(api|status|health)\./i.test(u.hostname)) return { tool: "add_monitor", args: { kind: "http", url: u.toString(), interval } };
      if (/(摘要|总结|讲了什么|summar)/i.test(t)) return { tool: "summarize_url", args: { url: u.toString() } };
      if (/(作为|当作|加到|放到).*(站点|导航)/.test(t)) return { tool: "add_bookmark", args: { url: u.toString(), as: "site" } };
      if (/(稍后读|收藏这篇|文章|内容)/.test(t)) return { tool: "add_bookmark", args: { url: u.toString(), as: "content" } };
      return { tool: "add_bookmark", args: { url: u.toString(), as: "auto" } };
    }
  }
  if (/(书签小工具|小书签|bookmarklet|一键保存|一键收藏)/i.test(t)) return { tool: "get_bookmarklet", args: {} };
  if (/导出/.test(t) && /(书签|收藏|html|全部)/i.test(t)) return { tool: "export_bookmarks", args: {} };
  if (/(立即|马上|现在)?备份(一下|一次)?$|^备份/.test(t) && !/恢复|列表/.test(t)) return { tool: "backup_now", args: {} };
  if (/备份列表|有哪些备份|列出备份/.test(t)) return { tool: "list_backups", args: {} };
  if (/(监控|服务器).*(状态|怎么样|正常吗|异常|挂)/.test(t) || /^(状态|异常)$/.test(t)) return { tool: "monitor_status", args: { only_problems: /异常|挂/.test(t) } };
  if (/^(分类|有哪些分类|列出分类)/.test(t)) return { tool: "list_categories", args: {} };
  return null;
}

/** inputs the rules handle exactly the same way the model would (a bare URL / SSH string / monitor request / attached file) */
function unambiguous(text: string, hasFile: boolean) {
  const t = text.trim();
  if (hasFile && !t) return true;
  if (/^ssh\s/i.test(t) || /^[\w.-]+@[\w.-]+(:\d+)?$/.test(t)) return true;
  const m = t.match(URL_RE);
  if (!m) return false;
  // one URL plus at most a short verb: "监控 https://…", "收藏 https://…", "https://… 加到站点"
  const rest = t.replace(m[0], "").replace(/[\s,，。:：]/g, "");
  return !rest || /^(请|帮我)?(监控|监测|收藏|添加|加入|保存|存一下|稍后读|加到站点|加到导航|作为站点|每\d+(秒|分钟)(检查一次)?)+$/.test(rest);
}

async function systemPrompt(ctx: Ctx) {
  const cats = await loadCategories();
  const [s, c, mons] = await Promise.all([prisma.site.count(), prisma.content.count(), prisma.monitor.count()]);
  const fmt = (k: "site" | "content") => cats.filter((x) => x.kind === k).slice(0, 60).map((x) => `${x.name}(${x.count})`).join("、") || "无";
  return (
    `你是「夜航书签」(Nocta) 的 AI 助手，可以调用工具直接操作这个自托管书签导航站。今天是 ${new Date().toISOString().slice(0, 10)}。\n` +
    `现状：${s} 个站点、${c} 条收藏内容、${mons} 个监控。\n站点分类：${fmt("site")}\n收藏分类：${fmt("content")}\n` +
    (ctx.attachment ? `用户在这条消息里附加了书签文件「${ctx.attachment.name ?? "bookmarks.html"}」，要导入就调用 import_bookmarks。\n` : "") +
    `规则：\n- 提到某个书签 / 监控但没有 id 时，先用 search_items 或 monitor_status 找到 id，再操作。\n` +
    `- 删除、恢复备份、批量导入、修改设置、超过 20 条的批量移动 / 置顶，工具会自动给用户弹出确认卡片；直接调用工具，不要先在文字里问用户要不要确认。\n` +
    `- 粘贴网址：首页 / 裸域名加为站点，具体文章、视频、仓库页面加为收藏内容；SSH 字符串添加服务器监控（绝不索要密码）；API / health 地址添加 HTTP 监控。\n` +
    `- 工具结果会以卡片形式显示给用户，回复只需一两句中文总结，不要重复列出卡片里的内容，不要编造没有调用过的结果。`
  );
}

function jsonModePrompt(admin: boolean) {
  const list = TOOLS.filter((t) => admin || t.guest).map((t) => `- ${t.name}：${t.description} 参数：${JSON.stringify((t.parameters as { properties?: unknown }).properties ?? {})}`).join("\n");
  return `\n\n你不能直接调用函数，改为每次只输出一个 JSON 对象：\n调用工具：{"tool":"工具名","args":{...}}\n完成后回复用户：{"reply":"中文回复"}\n可用工具：\n${list}`;
}

const pickJSON = (s: string) => {
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(s.slice(a, b + 1)) as { tool?: string; args?: Record<string, unknown>; reply?: string; calls?: { tool: string; args?: Record<string, unknown> }[] };
  } catch {
    return null;
  }
};

const LOOKUPS = new Set(["search_items", "monitor_status", "list_categories"]);
class Acc {
  private list: { tool: string; card: AgentCard }[] = [];
  effects: AgentEffect[] = [];
  confirm = false;
  add(o: Out, tool = "") {
    for (const card of o.cards ?? []) this.list.push({ tool, card });
    if (o.effects) this.effects.push(...o.effects);
    if (o.confirm) this.confirm = true;
  }
  /**
   * what the chat shows: when the turn changed something (or asks to confirm), the lookups the model made on the
   * way are dropped; a bookmark that several tools touched is shown once, in its final state
   */
  get cards(): AgentCard[] {
    const acted = this.effects.length > 0 || this.confirm || this.list.some((x) => !LOOKUPS.has(x.tool) && x.card.type !== "items");
    const keep = this.list.filter((x) => !(acted && LOOKUPS.has(x.tool) && this.list.some((y) => !LOOKUPS.has(y.tool))));
    const last = new Map<string, number>();
    keep.forEach((x, i) => {
      if (x.card.type !== "items") return;
      for (const it of [...(x.card.sites ?? []), ...(x.card.contents ?? []), ...(x.card.monitors ?? [])]) last.set(it.id, i);
    });
    return keep
      .map((x, i) => {
        if (x.card.type !== "items") return x.card;
        const c = x.card;
        const mine = <T extends { id: string }>(l?: T[]) => l?.filter((it) => last.get(it.id) === i);
        return { ...c, sites: mine(c.sites), contents: mine(c.contents), monitors: mine(c.monitors) };
      })
      .filter((c) => c.type !== "items" || (c.sites?.length ?? 0) + (c.contents?.length ?? 0) + (c.monitors?.length ?? 0) > 0);
  }
}
const forModel = (o: Out) => JSON.stringify(o.result ?? null).slice(0, 6000);

async function toolsAgent(msgs: ChatMsg[], ctx: Ctx, acc: Acc): Promise<string | null> {
  const tools = toolDefs(ctx.admin);
  for (let step = 0; step < MAX_STEPS; step++) {
    const r = await chatTools(msgs, tools);
    if (r.unsupported) return null;
    const m = r.message;
    if (!m.tool_calls?.length) return (m.content ?? "").trim() || "好的。";
    msgs.push({ role: "assistant", content: m.content ?? null, tool_calls: m.tool_calls });
    for (const call of m.tool_calls) {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {
        /* keep {} */
      }
      const out = await runTool(call.function.name, args, ctx);
      acc.add(out, call.function.name);
      msgs.push({ role: "tool", tool_call_id: call.id, content: forModel(out) });
    }
    if (acc.confirm) return (m.content ?? "").trim() || "请确认：";
  }
  return "已完成。";
}

async function jsonAgent(msgs: ChatMsg[], ctx: Ctx, acc: Acc): Promise<string> {
  const plain = msgs.map((m) => ({ role: m.role === "tool" ? ("user" as const) : (m.role as "system" | "user" | "assistant"), content: String(m.content ?? "") }));
  plain[0] = { ...plain[0], content: plain[0].content + jsonModePrompt(ctx.admin) };
  for (let step = 0; step < MAX_STEPS; step++) {
    const out = await chatRaw(plain);
    const j = pickJSON(out);
    if (!j) return out.trim().slice(0, 600) || "好的。";
    const calls = j.calls?.length ? j.calls : j.tool ? [{ tool: j.tool, args: j.args }] : [];
    if (!calls.length) return (j.reply ?? "").trim() || "好的。";
    plain.push({ role: "assistant", content: JSON.stringify(j) });
    const results: string[] = [];
    for (const c of calls.slice(0, 4)) {
      const o = await runTool(c.tool, c.args ?? {}, ctx);
      acc.add(o, c.tool);
      results.push(`工具 ${c.tool} 的结果：${forModel(o)}`);
    }
    if (acc.confirm) return "请确认：";
    plain.push({ role: "user", content: `${results.join("\n")}\n继续：需要的话再调用工具，否则输出 {"reply":"..."}` });
  }
  return "已完成。";
}

async function rulesReply(text: string, ctx: Ctx, acc: Acc): Promise<string> {
  const plan = rulePlan(text, !!ctx.attachment) ?? { tool: "search_items", args: { query: searchTerms(text) || text } };
  const o = await runTool(plan.tool, plan.args, ctx);
  acc.add(o, plan.tool);
  const r = o.result as Record<string, unknown> & { error?: string };
  if (r?.error) return String(r.error);
  switch (plan.tool) {
    case "search_items": {
      const n = acc.cards.reduce((k, c) => k + (c.type === "items" ? (c.sites?.length ?? 0) + (c.contents?.length ?? 0) + (c.monitors?.length ?? 0) : 0), 0);
      const q = String(plan.args.query);
      return n ? `找到 ${n} 条与「${q}」相关的记录：` : `没有找到与「${q}」相关的记录。`;
    }
    case "add_bookmark":
      return r.added === "site" ? `已添加到「站点导航」：${r.name}${r.fetched === false ? "（没能读取页面信息）" : ""}` : `已收藏到「收藏内容」：${r.title}`;
    case "add_monitor":
      return r.added === "server" ? `已添加服务器：${r.name}\n在服务器上运行下面这一行安装探针：` : `已添加 HTTP 监控：${r.name}，每 ${r.interval} 秒检查一次`;
    case "import_bookmarks":
      return acc.confirm ? "请确认：" : `文件里的书签都已存在。`;
    case "export_bookmarks":
      return "书签已准备好：";
    case "backup_now":
      return "备份完成";
    case "list_backups":
      return "最近的备份：";
    case "get_bookmarklet":
      return "把它拖到浏览器书签栏，在任意网页点一下就能存到夜航：";
    case "monitor_status": {
      const s = (r as { summary?: { up: number; warn: number; down: number } }).summary;
      return s ? `在线 ${s.up} · 告警 ${s.warn} · 离线 ${s.down}` : "";
    }
    case "summarize_url":
      return "";
    case "list_categories":
      return "现有分类：";
  }
  return "好的。";
}

export async function POST(req: Request) {
  const b = await body<{ message?: string; history?: Hist[]; sessionId?: string; attachment?: { token?: string; name?: string } }>(req);
  const text = (b.message ?? "").trim().slice(0, 2000);
  const hasFile = !!b.attachment?.token;
  if (!text && !hasFile) return fail("说点什么吧");
  // same visibility rules as the rest of the app: private instances need a login, and visitors
  // never see monitors (hosts / IPs) unless PUBLIC_MONITORS is on
  if (!(await canView())) return fail("需要登录", 401);
  const admin = await isAdmin();
  const env = await getSettings();
  const ctx: Ctx = { admin, publicMonitors: env.publicMonitors, attachment: hasFile && admin ? { token: String(b.attachment!.token), name: b.attachment?.name?.slice(0, 120) } : undefined };
  const acc = new Acc();
  let mode: AgentReply["mode"] = "rules";
  let reply = "";
  const said = text || "导入这个书签文件";
  // v0.6.0: the admin's conversation lives on the server; visitors keep the in-memory chat
  const session = admin ? await openSession(typeof b.sessionId === "string" ? b.sessionId : undefined, said) : null;
  try {
    // only the admin spends AI tokens; visitors (and unambiguous inputs) get the rules
    if (env.aiEnabled && admin && !unambiguous(text, hasFile)) {
      const system = await systemPrompt(ctx);
      const history = session ? await contextFor(session.id, estTokens(system), said, env.aiContextTokens) : [];
      const msgs: ChatMsg[] = [{ role: "system", content: system }, ...history, { role: "user", content: said }];
      if (session) await addMessage(session.id, "user", said, [], b.attachment?.name?.slice(0, 120));
      const viaTools = (await toolsUnsupported()) ? null : await toolsAgent(msgs, ctx, acc);
      if (viaTools != null) {
        mode = "tools";
        reply = viaTools;
      } else {
        mode = "json";
        reply = await jsonAgent(msgs, ctx, acc);
      }
    } else {
      if (session) await addMessage(session.id, "user", said, [], b.attachment?.name?.slice(0, 120));
      reply = await rulesReply(text || "导入", ctx, acc);
    }
  } catch (e) {
    console.warn("[nocta] assistant:", e instanceof Error ? e.message : e);
    // the model failed mid-way: fall back to the rules for this message
    if (!acc.cards.length && !acc.effects.length) {
      mode = "rules";
      reply = await rulesReply(text || "导入", ctx, acc).catch((x) => `没能完成：${x instanceof Error ? x.message : String(x)}`);
    } else reply = `没能全部完成：${e instanceof Error ? e.message : String(e)}`;
  }
  const out: AgentReply = { reply, cards: acc.cards, effects: acc.effects, mode };
  if (session) {
    const m = await addMessage(session.id, "assistant", reply, acc.cards).catch(() => null);
    out.sessionId = session.id;
    out.title = session.title;
    out.msgId = m?.id;
  }
  return json(out);
}
