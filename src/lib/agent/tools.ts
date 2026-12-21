import "server-only";
import { randomBytes } from "node:crypto";
import type { Category, Content, Site } from "@prisma/client";
import { prisma } from "../db";
import { addByUrl, autoKind, guessContentType } from "../bookmarks";
import { convertItem } from "../convert";
import { classifyByMeta, classifyByUrl, combine, SURE } from "../classify";
import { chatJSON } from "../ai";
import { contentDTO, loadCategories, monitorDTO, monitorsWithStats, siteDTO } from "../data";
import { fetchMeta } from "../metadata";
import { removeIconFile } from "../icons";
import { addLink, siteWithLinks } from "../sitelinks";
import { clampInterval, createHttpMonitor, createServerMonitor, parseSsh } from "../monitor";
import { getSettings, saveSettings, publicSettings, type SettingKey } from "../settings";
import { lastStatus, listBackups, restoreBackup, runBackup, s3Ready } from "../backup";
import { getPreview, start as startImport } from "../importer";
import { clip, domainOf, joinTags, normalizeUrl } from "../utils";
import type { AgentCard, AgentEffect, ImportPreviewDTO } from "../agent-types";

/*
 * The AI 助手's tools (v0.5.0). Each one works on the database directly (same rules as the REST routes) and
 * returns: `result` (compact JSON for the model), `cards` (what the chat shows), `effects` (what the page changes
 * locally — no full reload). Destructive / bulk tools do not act: they prepare a confirmation that the user approves
 * in the chat (custom card), and only /api/assistant/confirm executes it.
 */

export interface Ctx { admin: boolean; publicMonitors: boolean; attachment?: { token: string; name?: string } }
export interface Out { result: unknown; cards?: AgentCard[]; effects?: AgentEffect[]; confirm?: boolean }
type Args = Record<string, unknown>;
interface Tool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** guests may use it (still subject to the public-monitor setting) */
  guest?: boolean;
  run: (a: Args, ctx: Ctx) => Promise<Out>;
}

/* ---------------- pending confirmations ---------------- */

type Pending = { action: string; payload: unknown; at: number };
const g = globalThis as unknown as { __noctaPending?: Map<string, Pending> };
const pending = () => (g.__noctaPending ??= new Map());
function propose(action: string, payload: unknown, card: { title: string; lines: string[]; more?: number; danger?: boolean; confirmText: string; import?: ImportPreviewDTO }): Out {
  const now = Date.now();
  for (const [k, v] of pending()) if (now - v.at > 15 * 60_000) pending().delete(k);
  const id = randomBytes(9).toString("base64url");
  pending().set(id, { action, payload, at: now });
  return { result: { status: "waiting_for_user_confirmation", summary: card.title }, cards: [{ type: "confirm", id, action, ...card }], confirm: true };
}
export function takePending(id: string) {
  const p = pending().get(id);
  pending().delete(id);
  return p && Date.now() - p.at < 15 * 60_000 ? p : null;
}

/* ---------------- helpers ---------------- */

const str = (v: unknown, n = 300) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()).slice(0, 500) : []);
const kindArg = (v: unknown): "site" | "content" | undefined => (v === "site" || v === "content" ? v : v === "站点" ? "site" : v === "收藏" || v === "内容" ? "content" : undefined);
const like = (q: string) => q.toLowerCase();

async function findCategory(kind: "site" | "content", name: string): Promise<Category | null> {
  const n = name.trim();
  if (!n) return null;
  const cats = await prisma.category.findMany({ where: { kind } });
  return cats.find((c) => c.name === n) ?? cats.find((c) => c.name.toLowerCase() === n.toLowerCase()) ?? cats.find((c) => c.name.replace(/\s/g, "").toLowerCase() === n.replace(/\s/g, "").toLowerCase()) ?? null;
}
const catNames = async (kind: "site" | "content") => (await prisma.category.findMany({ where: { kind }, orderBy: { sort: "asc" } })).map((c) => c.name);

/** items matching a free-text query (name / title / URL / description / tags / category name) */
async function matchItems(kind: "site" | "content" | undefined, q: string, limit = 500) {
  const query = like(q);
  const cats = await prisma.category.findMany({ select: { id: true, name: true, kind: true } });
  const catIds = cats.filter((c) => c.name.toLowerCase() === query).map((c) => c.id);
  // best matches first: exact name, name prefix, then anything that contains the query (list order)
  const sites = kind === "content" ? [] : await prisma.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM Site WHERE instr(lower(name || char(1) || url || char(1) || description), ?) > 0 ${catIds.length ? `OR categoryId IN (${catIds.map(() => "?").join(",")})` : ""} ORDER BY (lower(name) = ?) DESC, (instr(lower(name), ?) = 1) DESC, pinned DESC, sort ASC LIMIT ${limit}`, query, ...catIds, query, query);
  const contents = kind === "site" ? [] : await prisma.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM Content WHERE instr(lower(title || char(1) || url || char(1) || summary || char(1) || tags || char(1) || domain), ?) > 0 ${catIds.length ? `OR categoryId IN (${catIds.map(() => "?").join(",")})` : ""} ORDER BY (lower(title) = ?) DESC, (instr(lower(title), ?) = 1) DESC, pinned DESC, sort ASC LIMIT ${limit}`, query, ...catIds, query, query);
  return { sites: sites.map((x) => x.id), contents: contents.map((x) => x.id) };
}

/** the target set of a bulk tool: explicit ids (any kind) or a query / domain */
async function resolveTargets(a: Args) {
  const kind = kindArg(a.kind);
  const ids = strs(a.ids);
  if (ids.length) {
    const [s, c] = await Promise.all([
      kind === "content" ? [] : prisma.site.findMany({ where: { id: { in: ids } }, include: { links: true } }),
      kind === "site" ? [] : prisma.content.findMany({ where: { id: { in: ids } } }),
    ]);
    return { sites: s as (Site & { links: { url: string }[] })[], contents: c as Content[] };
  }
  const domain = str(a.domain).replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "").toLowerCase();
  const q = str(a.query);
  if (domain) {
    const [s, c] = await Promise.all([
      kind === "content" ? [] : prisma.site.findMany({ where: { url: { contains: domain } }, include: { links: true } }),
      kind === "site" ? [] : prisma.content.findMany({ where: { url: { contains: domain } } }),
    ]);
    const onDomain = (u: string) => {
      const h = domainOf(u);
      return h === domain || h.endsWith("." + domain);
    };
    return { sites: (s as (Site & { links: { url: string }[] })[]).filter((x) => onDomain(x.url)), contents: (c as Content[]).filter((x) => onDomain(x.url)) };
  }
  if (q) {
    const m = await matchItems(kind, q);
    const [s, c] = await Promise.all([prisma.site.findMany({ where: { id: { in: m.sites } }, include: { links: true } }), prisma.content.findMany({ where: { id: { in: m.contents } } })]);
    return { sites: s, contents: c };
  }
  return { sites: [], contents: [] };
}

const brief = (x: { sites: Site[]; contents: Content[] }) => [...x.sites.map((s) => `站点 · ${s.name}（${domainOf(s.url)}）`), ...x.contents.map((c) => `收藏 · ${clip(c.title, 40)}`)];
const nothing = (what = "没有找到匹配的书签"): Out => ({ result: { error: what } });
const withLinks = async (ids: string[]) => (await prisma.site.findMany({ where: { id: { in: ids } }, include: { links: { orderBy: { sort: "asc" } } } })).map(siteDTO);

/* ---------------- tool catalogue ---------------- */

const KIND = { type: "string", enum: ["site", "content"], description: "site = 站点导航，content = 收藏内容" };
const IDS = { type: "array", items: { type: "string" }, description: "书签 id（来自 search_items）" };

export const TOOLS: Tool[] = [
  {
    name: "search_items",
    description: "搜索站点、收藏内容和监控（名称、网址、描述、标签、分类名）。改动某个书签前先用它拿到 id。",
    guest: true,
    parameters: { type: "object", properties: { query: { type: "string" }, kind: { type: "string", enum: ["site", "content", "monitor", "all"] }, limit: { type: "number" } }, required: ["query"] },
    async run(a, ctx) {
      const q = str(a.query, 100);
      const kind = a.kind === "monitor" ? "monitor" : kindArg(a.kind);
      const limit = Math.min(30, Math.max(1, Number(a.limit) || 12));
      const m = kind === "monitor" ? { sites: [], contents: [] } : await matchItems(kind, q, limit + 1);
      const [sites, contents] = await Promise.all([withLinks(m.sites.slice(0, limit)), prisma.content.findMany({ where: { id: { in: m.contents.slice(0, limit) } } }).then((r) => r.map(contentDTO))]);
      const order = (ids: string[]) => (x: { id: string }, y: { id: string }) => ids.indexOf(x.id) - ids.indexOf(y.id);
      sites.sort(order(m.sites));
      contents.sort(order(m.contents));
      const showMon = (ctx.admin || ctx.publicMonitors) && (kind === "monitor" || !kind);
      const mons = showMon ? await prisma.monitor.findMany({ where: { OR: [{ name: { contains: q } }, { url: { contains: q } }, { host: { contains: q } }] }, take: 8 }) : [];
      const monitors = await monitorsWithStats(mons, ctx.admin);
      const cats = new Map((await prisma.category.findMany()).map((c) => [c.id, c.name]));
      const more = Math.max(0, m.sites.length - limit) + Math.max(0, m.contents.length - limit);
      return {
        result: {
          sites: sites.map((s) => ({ id: s.id, name: s.name, url: s.url, category: s.categoryId ? cats.get(s.categoryId) : "未分类", pinned: s.pinned, backups: s.backups.length })),
          contents: contents.map((c) => ({ id: c.id, title: c.title, url: c.url, category: c.categoryId ? cats.get(c.categoryId) : "未分类", pinned: c.pinned, tags: c.tags })),
          monitors: monitors.map((x) => ({ id: x.id, kind: x.kind, name: x.name, status: x.status })),
          more,
        },
        cards: sites.length + contents.length + monitors.length ? [{ type: "items", sites, contents, monitors, more }] : [],
      };
    },
  },
  {
    name: "list_categories",
    description: "列出分类及每个分类里的书签数量。",
    guest: true,
    parameters: { type: "object", properties: { kind: KIND } },
    async run(a) {
      const kind = kindArg(a.kind);
      const cats = (await loadCategories()).filter((c) => !kind || c.kind === kind);
      const items = cats.map((c) => ({ name: c.name, kind: c.kind, count: c.count }));
      return { result: items, cards: [{ type: "categories", items }] };
    },
  },
  {
    name: "add_bookmark",
    description: "按网址添加书签。首页/裸域名通常是站点，具体文章、视频、仓库页面是收藏内容；不确定时 as 用 auto。",
    parameters: { type: "object", properties: { url: { type: "string" }, as: { type: "string", enum: ["auto", "site", "content"] }, category: { type: "string", description: "分类名（可选）" } }, required: ["url"] },
    async run(a) {
      const u = normalizeUrl(str(a.url, 2000));
      if (!u) return { result: { error: "网址无效" } };
      const force = a.as === "site" || a.as === "content" ? a.as : undefined;
      const kind = force ?? (str(a.category) ? (await autoKind(u)).kind : undefined);
      const cat = kind && str(a.category) ? await findCategory(kind, str(a.category)) : null;
      const r = await addByUrl(u.toString(), kind, { categoryId: cat?.id });
      if (r.kind === "site") {
        const s = siteDTO((await siteWithLinks(r.site.id)) ?? r.site);
        return { result: { added: "site", id: s.id, name: s.name, fetched: r.fetched }, cards: [{ type: "items", sites: [s] }], effects: [{ type: "site", item: s }] };
      }
      const c = contentDTO(r.content);
      return { result: { added: "content", id: c.id, title: c.title, summary: c.summary, tags: c.tags }, cards: [{ type: "items", contents: [c] }], effects: [{ type: "content", item: c }] };
    },
  },
  {
    name: "convert_item",
    description: "把一个站点转为收藏内容，或把一条收藏转为站点（保留名称、网址、图标、置顶，分类取同名分类）。kind 是它现在的类型。",
    parameters: { type: "object", properties: { kind: KIND, id: { type: "string" } }, required: ["kind", "id"] },
    async run(a) {
      const kind = kindArg(a.kind);
      if (kind !== "site" && kind !== "content") return { result: { error: "kind 必须是 site 或 content" } };
      try {
        const r = await convertItem(kind, str(a.id));
        const remove = { type: "remove" as const, kind, ids: [r.from] };
        if (r.kind === "site") return { result: { converted: "site", id: r.site.id, name: r.site.name }, cards: [{ type: "items", sites: [r.site] }], effects: [remove, { type: "site", item: r.site }] };
        return { result: { converted: "content", id: r.content.id, title: r.content.title }, cards: [{ type: "items", contents: [r.content] }], effects: [remove, { type: "content", item: r.content }] };
      } catch (e) {
        return { result: { error: e instanceof Error ? e.message : "转换失败" } };
      }
    },
  },
  {
    name: "update_item",
    description: "修改一个书签：站点可改 name/url/description，收藏可改 title/summary/tags/note/read。",
    parameters: { type: "object", properties: { kind: KIND, id: { type: "string" }, name: { type: "string" }, url: { type: "string" }, description: { type: "string" }, title: { type: "string" }, summary: { type: "string" }, tags: { type: "array", items: { type: "string" } }, note: { type: "string" }, read: { type: "boolean" } }, required: ["id"] },
    async run(a) {
      const id = str(a.id);
      const site = await prisma.site.findUnique({ where: { id } });
      if (site) {
        const data: Record<string, unknown> = {};
        if (str(a.name)) data.name = str(a.name, 40);
        if (str(a.description) || a.description === "") data.description = str(a.description, 200);
        if (str(a.url)) {
          const u = normalizeUrl(str(a.url, 2000));
          if (!u) return { result: { error: "网址无效" } };
          data.url = u.toString();
        }
        await prisma.site.update({ where: { id }, data });
        const s = siteDTO((await siteWithLinks(id))!);
        return { result: { updated: s.name }, cards: [{ type: "items", sites: [s] }], effects: [{ type: "site", item: s }] };
      }
      const c0 = await prisma.content.findUnique({ where: { id } });
      if (!c0) return nothing("书签不存在");
      const data: Record<string, unknown> = {};
      if (str(a.title)) data.title = str(a.title, 200);
      if (typeof a.summary === "string") data.summary = str(a.summary, 500);
      if (Array.isArray(a.tags)) data.tags = joinTags(a.tags);
      if (typeof a.note === "string") data.note = str(a.note, 5000);
      if (typeof a.read === "boolean") data.read = a.read;
      const c = contentDTO(await prisma.content.update({ where: { id }, data }));
      return { result: { updated: c.title }, cards: [{ type: "items", contents: [c] }], effects: [{ type: "content", item: c }] };
    },
  },
  {
    name: "move_items",
    description: "把书签移动到某个分类（category 为分类名，「未分类」表示移出分类）。用 ids，或 query / domain 匹配。",
    parameters: { type: "object", properties: { ids: IDS, query: { type: "string" }, domain: { type: "string" }, kind: KIND, category: { type: "string" } }, required: ["category"] },
    async run(a) {
      const t = await resolveTargets(a);
      if (!t.sites.length && !t.contents.length) return nothing();
      const name = str(a.category);
      const none = /^(未分类|无|none)$/i.test(name);
      const sc = none ? null : await findCategory("site", name);
      const cc = none ? null : await findCategory("content", name);
      if (!none && ((t.sites.length && !sc) || (t.contents.length && !cc))) {
        const missing = t.sites.length && !sc ? "site" : "content";
        return { result: { error: `没有叫「${name}」的${missing === "site" ? "站点" : "收藏"}分类`, categories: await catNames(missing) } };
      }
      const n = t.sites.length + t.contents.length;
      const payload = { sites: t.sites.map((s) => s.id), contents: t.contents.map((c) => c.id), site: sc?.id ?? null, content: cc?.id ?? null, name: none ? "未分类" : name };
      if (n > 20) return propose("move", payload, { title: `把 ${n} 个书签移动到「${payload.name}」？`, lines: brief(t).slice(0, 8), more: Math.max(0, n - 8), confirmText: "移动" });
      return commit("move", payload);
    },
  },
  {
    name: "pin_items",
    description: "置顶或取消置顶书签（pinned=true 置顶）。",
    parameters: { type: "object", properties: { ids: IDS, query: { type: "string" }, domain: { type: "string" }, kind: KIND, pinned: { type: "boolean" } }, required: ["pinned"] },
    async run(a) {
      const t = await resolveTargets(a);
      if (!t.sites.length && !t.contents.length) return nothing();
      const payload = { sites: t.sites.map((s) => s.id), contents: t.contents.map((c) => c.id), pinned: a.pinned !== false };
      const n = payload.sites.length + payload.contents.length;
      if (n > 20) return propose("pin", payload, { title: `${payload.pinned ? "置顶" : "取消置顶"} ${n} 个书签？`, lines: brief(t).slice(0, 8), more: Math.max(0, n - 8), confirmText: payload.pinned ? "置顶" : "取消置顶" });
      return commit("pin", payload);
    },
  },
  {
    name: "delete_items",
    description: "删除书签（会先让用户确认）。用 ids，或 domain（如 example.com，含子域名）/ query 匹配。",
    parameters: { type: "object", properties: { ids: IDS, domain: { type: "string" }, query: { type: "string" }, kind: KIND } },
    async run(a) {
      const t = await resolveTargets(a);
      const n = t.sites.length + t.contents.length;
      if (!n) return nothing();
      return propose("delete", { sites: t.sites.map((s) => s.id), contents: t.contents.map((c) => c.id) }, { title: `删除 ${n} 个书签？`, lines: brief(t).slice(0, 8), more: Math.max(0, n - 8), danger: true, confirmText: "删除" });
    },
  },
  {
    name: "add_backup_link",
    description: "给站点添加备用链接（site_id 来自 search_items）。",
    parameters: { type: "object", properties: { site_id: { type: "string" }, url: { type: "string" }, note: { type: "string" } }, required: ["site_id", "url"] },
    async run(a) {
      try {
        const s = siteDTO((await addLink(str(a.site_id), str(a.url, 2000), str(a.note, 40)))!);
        return { result: { ok: true, site: s.name, links: 1 + s.backups.length }, cards: [{ type: "items", sites: [s] }], effects: [{ type: "site", item: s }] };
      } catch (e) {
        return { result: { error: e instanceof Error ? e.message : "添加失败" } };
      }
    },
  },
  {
    name: "create_category",
    description: "新建分类。",
    parameters: { type: "object", properties: { kind: KIND, name: { type: "string" }, icon: { type: "string", description: "lucide 图标名，可选" } }, required: ["kind", "name"] },
    async run(a) {
      const kind = kindArg(a.kind) ?? "site";
      const name = str(a.name, 20);
      if (!name) return { result: { error: "缺少分类名" } };
      if (await findCategory(kind, name)) return { result: { error: "已存在同名分类" } };
      const max = await prisma.category.aggregate({ where: { kind }, _max: { sort: true } });
      await prisma.category.create({ data: { kind, name, icon: str(a.icon, 32) || "folder", sort: (max._max.sort ?? -1) + 1 } });
      return { result: { created: name, kind }, effects: [{ type: "categories", items: await loadCategories() }] };
    },
  },
  {
    name: "rename_category",
    description: "重命名分类或更换图标。",
    parameters: { type: "object", properties: { kind: KIND, name: { type: "string" }, new_name: { type: "string" }, icon: { type: "string" } }, required: ["kind", "name"] },
    async run(a) {
      const kind = kindArg(a.kind) ?? "site";
      const c = await findCategory(kind, str(a.name));
      if (!c) return { result: { error: "分类不存在", categories: await catNames(kind) } };
      const nn = str(a.new_name, 20);
      if (nn && nn !== c.name && (await findCategory(kind, nn))) return { result: { error: "已存在同名分类" } };
      await prisma.category.update({ where: { id: c.id }, data: { ...(nn ? { name: nn } : {}), ...(str(a.icon) ? { icon: str(a.icon, 32) } : {}) } });
      return { result: { renamed: c.name, to: nn || c.name }, effects: [{ type: "categories", items: await loadCategories() }] };
    },
  },
  {
    name: "delete_category",
    description: "删除分类（其中的书签变为未分类；会先让用户确认）。",
    parameters: { type: "object", properties: { kind: KIND, name: { type: "string" } }, required: ["kind", "name"] },
    async run(a) {
      const kind = kindArg(a.kind) ?? "site";
      const c = await findCategory(kind, str(a.name));
      if (!c) return { result: { error: "分类不存在", categories: await catNames(kind) } };
      const n = kind === "site" ? await prisma.site.count({ where: { categoryId: c.id } }) : await prisma.content.count({ where: { categoryId: c.id } });
      return propose("delete_category", { id: c.id, name: c.name, kind }, { title: `删除分类「${c.name}」？`, lines: [n ? `其中 ${n} 个书签会变为未分类` : "分类是空的"], danger: true, confirmText: "删除" });
    },
  },
  {
    name: "reorder_categories",
    description: "调整分类顺序：names 为新的顺序（没列出的保持原相对顺序排在后面）。",
    parameters: { type: "object", properties: { kind: KIND, names: { type: "array", items: { type: "string" } } }, required: ["kind", "names"] },
    async run(a) {
      const kind = kindArg(a.kind) ?? "site";
      const cats = await prisma.category.findMany({ where: { kind }, orderBy: [{ sort: "asc" }, { createdAt: "asc" }] });
      const want = strs(a.names).map((n) => cats.find((c) => c.name === n || c.name.toLowerCase() === n.toLowerCase())).filter((c): c is Category => !!c);
      const order = [...new Set([...want, ...cats])];
      await prisma.$transaction(order.map((c, i) => prisma.category.update({ where: { id: c.id }, data: { sort: i } })));
      return { result: { order: order.map((c) => c.name) }, effects: [{ type: "categories", items: await loadCategories() }] };
    },
  },
  {
    name: "add_monitor",
    description: "添加监控：kind=http 监控网址 / API（url）；kind=server 监控服务器（ssh 字符串如 ssh root@1.2.3.4 -p 2222）。服务器默认 mode=ssh（夜航通过 SSH 登录采集，无需安装）；mode=agent 为探针推送（显示安装命令）。绝不在对话中索取或接收密码 / 私钥：创建后告诉用户点开该监控，在表单里填写凭据。",
    parameters: { type: "object", properties: { kind: { type: "string", enum: ["http", "server"] }, mode: { type: "string", enum: ["ssh", "agent"] }, url: { type: "string" }, ssh: { type: "string" }, name: { type: "string" }, interval: { type: "number", description: "秒" } }, required: ["kind"] },
    async run(a) {
      try {
        if (a.kind === "server") {
          const p = parseSsh(str(a.ssh || a.url, 300));
          if (!p) return { result: { error: "无法识别 SSH 地址，例如：ssh root@203.0.113.50 -p 2222" } };
          // credentials never pass through the chat: only host / port / user are taken here
          const mode = a.mode === "agent" ? "agent" : "ssh";
          const m = monitorDTO(await createServerMonitor({ ...p, mode, name: str(a.name, 60) || undefined, interval: Number(a.interval) || undefined }), {}, true);
          if (mode === "ssh")
            return { result: { added: "server", mode: "ssh", id: m.id, name: m.name, note: "已创建。请用户点开该监控，在表单中填写 SSH 密码或私钥（不要在对话里发送）" }, cards: [{ type: "items", monitors: [m] }], effects: [{ type: "monitor", item: m }] };
          return { result: { added: "server", mode: "agent", id: m.id, name: m.name, note: "已显示探针安装命令" }, cards: [{ type: "install", monitor: m }], effects: [{ type: "monitor", item: m }] };
        }
        const u = normalizeUrl(str(a.url, 2000));
        if (!u) return { result: { error: "请输入有效的 http(s) 地址" } };
        const m = monitorDTO(await createHttpMonitor({ url: u.toString(), name: str(a.name, 60) || undefined, interval: Number(a.interval) || undefined }), {}, true);
        return { result: { added: "http", id: m.id, name: m.name, interval: m.interval }, cards: [{ type: "items", monitors: [m] }], effects: [{ type: "monitor", item: m }] };
      } catch (e) {
        return { result: { error: e instanceof Error ? e.message : "创建失败" } };
      }
    },
  },
  {
    name: "update_monitor",
    description: "修改监控：name、interval（秒）、paused（暂停/恢复）、url（仅 HTTP）。",
    parameters: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, interval: { type: "number" }, paused: { type: "boolean" }, url: { type: "string" } }, required: ["id"] },
    async run(a) {
      const m = await prisma.monitor.findUnique({ where: { id: str(a.id) } });
      if (!m) return { result: { error: "监控不存在" } };
      const data: Record<string, unknown> = {};
      if (str(a.name)) data.name = str(a.name, 60);
      if (a.interval != null) data.interval = clampInterval(Number(a.interval));
      if (typeof a.paused === "boolean") Object.assign(data, { paused: a.paused, status: a.paused ? "paused" : "pending", ...(a.paused ? {} : { lastCheckedAt: null }) });
      if (str(a.url) && m.kind === "http") {
        const u = normalizeUrl(str(a.url, 2000));
        if (!u) return { result: { error: "网址无效" } };
        Object.assign(data, { url: u.toString(), lastCheckedAt: null });
      }
      const [dto] = await monitorsWithStats([await prisma.monitor.update({ where: { id: m.id }, data })], true);
      return { result: { updated: dto.name, status: dto.status }, cards: [{ type: "items", monitors: [dto] }], effects: [{ type: "monitor", item: dto }] };
    },
  },
  {
    name: "delete_monitors",
    description: "删除监控（会先让用户确认）。ids 来自 search_items / monitor_status，或用 query 匹配名称 / 地址。",
    parameters: { type: "object", properties: { ids: IDS, query: { type: "string" } } },
    async run(a) {
      const ids = strs(a.ids), q = str(a.query);
      const list = ids.length ? await prisma.monitor.findMany({ where: { id: { in: ids } } }) : q ? await prisma.monitor.findMany({ where: { OR: [{ name: { contains: q } }, { url: { contains: q } }, { host: { contains: q } }] } }) : [];
      if (!list.length) return nothing("没有找到匹配的监控");
      return propose("delete_monitors", { ids: list.map((m) => m.id) }, { title: `删除 ${list.length} 个监控？`, lines: list.slice(0, 8).map((m) => `${m.kind === "server" ? "服务器" : "HTTP"} · ${m.name}`), more: Math.max(0, list.length - 8), danger: true, confirmText: "删除" });
    },
  },
  {
    name: "monitor_status",
    description: "查询监控状态（在线 / 告警 / 离线），可按名称过滤，only_problems=true 只看异常。",
    guest: true,
    parameters: { type: "object", properties: { query: { type: "string" }, only_problems: { type: "boolean" } } },
    async run(a, ctx) {
      if (!ctx.admin && !ctx.publicMonitors) return { result: { error: "需要管理员登录才能查看监控" } };
      const q = str(a.query);
      let list = await monitorsWithStats(await prisma.monitor.findMany({ where: q ? { OR: [{ name: { contains: q } }, { url: { contains: q } }, { host: { contains: q } }] } : {}, orderBy: { createdAt: "asc" } }), ctx.admin);
      if (a.only_problems) list = list.filter((m) => m.status === "down" || m.status === "warn");
      const sum = { up: list.filter((m) => m.status === "up").length, warn: list.filter((m) => m.status === "warn").length, down: list.filter((m) => m.status === "down").length };
      return { result: { summary: sum, monitors: list.slice(0, 30).map((m) => ({ id: m.id, name: m.name, kind: m.kind, status: m.status, alert: m.alert, latency: m.lastLatency, uptime24h: m.uptime24h, cpu: m.cpu, mem: m.mem, disk: m.disk })) }, cards: list.length ? [{ type: "items", monitors: list.slice(0, 12), more: Math.max(0, list.length - 12) }] : [] };
    },
  },
  {
    name: "import_bookmarks",
    description: "导入用户在对话里附加的浏览器书签文件（HTML）：显示预览并让用户确认。",
    parameters: { type: "object", properties: {} },
    async run(_a, ctx) {
      const p = ctx.attachment ? getPreview(ctx.attachment.token) : null;
      if (!p) return { result: { error: "没有附加书签文件，请点回形针或把 HTML 文件拖到对话框里" } };
      if (!p.fresh) return { result: { total: p.total, new: 0, duplicates: p.duplicates, note: "全部已存在，无需导入" }, cards: [] };
      return propose("import", { token: p.token }, { title: `导入 ${p.fresh} 条书签？`, lines: [], confirmText: `导入 ${p.fresh} 条`, import: p });
    },
  },
  {
    name: "export_bookmarks",
    description: "导出全部书签为浏览器可导入的 HTML 文件（返回下载链接）。",
    parameters: { type: "object", properties: {} },
    async run() {
      const [s, c] = await Promise.all([prisma.site.count(), prisma.content.count()]);
      return { result: { ok: true, sites: s, contents: c }, cards: [{ type: "download", href: "/api/export/bookmarks", label: `下载书签 HTML（${s + c} 条）` }] };
    },
  },
  {
    name: "backup_now",
    description: "立即备份到 S3。",
    parameters: { type: "object", properties: {} },
    async run() {
      if (!s3Ready(await getSettings())) return { result: { error: "还没有配置 S3（设置 → 备份）" }, cards: [{ type: "download", href: "/api/backup/download", label: "下载备份文件" }] };
      try {
        const st = await runBackup("manual");
        return { result: { ok: true, key: st.key, size: st.size }, cards: [{ type: "backups", items: (await listBackups()).slice(0, 5), last: st }] };
      } catch (e) {
        return { result: { error: e instanceof Error ? e.message : "备份失败" } };
      }
    },
  },
  {
    name: "list_backups",
    description: "列出 S3 上的备份（最新在前）。",
    parameters: { type: "object", properties: {} },
    async run() {
      if (!s3Ready(await getSettings())) return { result: { error: "还没有配置 S3" } };
      try {
        const items = await listBackups();
        return { result: { count: items.length, items: items.slice(0, 10) }, cards: [{ type: "backups", items: items.slice(0, 8), last: await lastStatus() }] };
      } catch (e) {
        return { result: { error: e instanceof Error ? e.message : "无法读取备份列表" } };
      }
    },
  },
  {
    name: "restore_backup",
    description: "用某个备份覆盖当前全部数据（会先让用户确认；key 不填则用最新的备份）。",
    parameters: { type: "object", properties: { key: { type: "string" } } },
    async run(a) {
      if (!s3Ready(await getSettings())) return { result: { error: "还没有配置 S3" } };
      const items = await listBackups().catch(() => []);
      const b = str(a.key) ? items.find((x) => x.key === str(a.key) || x.key.endsWith(str(a.key))) : items[0];
      if (!b) return { result: { error: "没有找到这个备份", backups: items.slice(0, 5).map((x) => x.key) } };
      const at = new Date(b.at).toLocaleString("zh-CN", { hour12: false });
      return propose("restore", { key: b.key }, { title: "用这个备份覆盖当前数据？", lines: [`${at} · ${b.key.split("/").pop()}`, "恢复前会自动备份当前数据"], danger: true, confirmText: "恢复" });
    },
  },
  {
    name: "get_bookmarklet",
    description: "给出「存到夜航」书签小工具（拖到浏览器书签栏，在任意网页一键保存）。",
    parameters: { type: "object", properties: {} },
    async run() {
      return { result: { ok: true, note: "已显示书签小工具，拖到浏览器书签栏即可" }, cards: [{ type: "bookmarklet" }] };
    },
  },
  {
    name: "get_settings",
    description: "读取常用设置（不包含任何密钥）。",
    parameters: { type: "object", properties: {} },
    async run() {
      const { values } = await publicSettings();
      const s = await getSettings();
      const pick = Object.fromEntries(SAFE_KEYS.map((k) => [k, values[k]]));
      return { result: { ...pick, aiEnabled: s.aiEnabled, s3Configured: s3Ready(s), aiModel: s.aiModel }, cards: [{ type: "settings", rows: settingRows(pick) }] };
    },
  },
  {
    name: "update_settings",
    description: `修改设置（会先让用户确认）。可改：${"publicMode 访客可浏览、publicMonitors 访客可见监控、siteFailover 自动切换备用链接、timezone 时区、monitorScheduler 自动检查、allowPrivateMonitors 允许内网监控、allowPrivateFetch 允许抓取内网地址（图标/标题/封面）、retentionDays 保留天数、backupSchedule(off/daily/weekly)、backupHour、backupKeep"}。不能改密钥和密码。`,
    parameters: { type: "object", properties: { changes: { type: "object", description: "要修改的键值" } }, required: ["changes"] },
    async run(a) {
      const ch = (a.changes && typeof a.changes === "object" ? a.changes : {}) as Record<string, unknown>;
      const patch = Object.fromEntries(Object.entries(ch).filter(([k]) => (SAFE_KEYS as string[]).includes(k)));
      const refused = Object.keys(ch).filter((k) => !(SAFE_KEYS as string[]).includes(k));
      if (!Object.keys(patch).length) return { result: { error: "没有可以修改的设置项", refused } };
      return propose("settings", patch, { title: "修改这些设置？", lines: settingRows(patch).map((r) => `${r.label}：${r.value}`), confirmText: "保存" });
    },
  },
  {
    name: "summarize_url",
    description: "读取一个网址，给出标题、摘要，并判断适合作为站点还是收藏内容（不保存）。",
    guest: false,
    parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    async run(a) {
      const u = normalizeUrl(str(a.url, 2000));
      if (!u) return { result: { error: "网址无效" } };
      const meta = await fetchMeta(u.toString());
      const ai = await chatJSON<{ summary?: string; kind?: string; tags?: string[] }>(
        "阅读网页信息，输出中文摘要（≤90 字）、2-4 个标签，并判断是「站点」(site，网站/工具入口) 还是「内容」(content，具体文章/视频/帖子)。输出 JSON：{\"summary\":string,\"tags\":string[],\"kind\":\"site\"|\"content\"}",
        `URL：${u}\n标题：${meta.title}\n描述：${meta.description}\n正文片段：${meta.text.slice(0, 1500)}`,
        400,
      );
      // v0.6.0: confident URL rules / page metadata beat the model; the model beats the fallback
      const sure = combine(classifyByUrl(u), meta.ok ? classifyByMeta(meta) : null);
      const kind = sure && sure.conf >= SURE ? sure.kind : ai?.kind === "site" || ai?.kind === "content" ? ai.kind : sure?.kind ?? (await autoKind(u, meta)).kind;
      const card: AgentCard = { type: "summary", url: u.toString(), title: meta.title || domainOf(u.toString()), summary: clip(ai?.summary || meta.description || "", 300), kind, tags: (ai?.tags ?? []).slice(0, 4).map(String) };
      return { result: { title: card.title, summary: card.summary, suggested: kind, type: guessContentType(u, meta), readable: meta.ok }, cards: [card] };
    },
  },
];

const SAFE_KEYS: SettingKey[] = ["publicMode", "publicMonitors", "siteFailover", "timezone", "monitorScheduler", "allowPrivateMonitors", "allowPrivateFetch", "retentionDays", "backupSchedule", "backupHour", "backupKeep"];
const LABELS: Record<string, string> = { publicMode: "访客可浏览导航", publicMonitors: "访客可见服务监控", siteFailover: "自动切换备用链接", timezone: "时区", monitorScheduler: "自动检查", allowPrivateMonitors: "允许监控内网地址", allowPrivateFetch: "允许抓取内网地址", retentionDays: "历史数据保留天数", backupSchedule: "自动备份", backupHour: "备份时间", backupKeep: "备份保留份数" };
const fmtVal = (k: string, v: unknown) => (typeof v === "boolean" ? (v ? "开" : "关") : k === "backupSchedule" ? ({ off: "关闭", daily: "每天", weekly: "每周一" } as Record<string, string>)[String(v)] ?? String(v) : k === "backupHour" ? `${String(v).padStart(2, "0")}:00` : k === "timezone" && !v ? "跟随服务器" : String(v));
const settingRows = (o: Record<string, unknown>) => Object.entries(o).map(([k, v]) => ({ label: LABELS[k] ?? k, value: fmtVal(k, v) }));

export const toolByName = (n: string) => TOOLS.find((t) => t.name === n);
export const toolDefs = (admin: boolean) => TOOLS.filter((t) => admin || t.guest).map((t) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.parameters } }));

/** run one tool call with the permission check */
export async function runTool(name: string, args: Args, ctx: Ctx): Promise<Out> {
  const t = toolByName(name);
  if (!t) return { result: { error: `没有工具 ${name}` } };
  if (!ctx.admin && !t.guest) return { result: { error: "添加、修改和监控需要管理员权限，请先登录夜航后台。" } };
  try {
    return await t.run(args ?? {}, ctx);
  } catch (e) {
    return { result: { error: e instanceof Error ? e.message : String(e) } };
  }
}

/* ---------------- execution of confirmed / small actions ---------------- */

export async function commit(action: string, payload: unknown, opts: { ai?: boolean } = {}): Promise<Out & { text?: string }> {
  switch (action) {
    case "move": {
      const p = payload as { sites: string[]; contents: string[]; site: string | null; content: string | null; name: string };
      if (p.sites.length) await prisma.site.updateMany({ where: { id: { in: p.sites } }, data: { categoryId: p.site } });
      if (p.contents.length) await prisma.content.updateMany({ where: { id: { in: p.contents } }, data: { categoryId: p.content } });
      const [s, c] = await Promise.all([withLinks(p.sites), prisma.content.findMany({ where: { id: { in: p.contents } } }).then((r) => r.map(contentDTO))]);
      return { result: { moved: s.length + c.length, to: p.name }, text: `已把 ${s.length + c.length} 个书签移动到「${p.name}」`, cards: [{ type: "items", sites: s.slice(0, 12), contents: c.slice(0, 12), more: Math.max(0, s.length + c.length - 24) }], effects: [...s.map((item) => ({ type: "site" as const, item })), ...c.map((item) => ({ type: "content" as const, item }))] };
    }
    case "pin": {
      const p = payload as { sites: string[]; contents: string[]; pinned: boolean };
      if (p.sites.length) await prisma.site.updateMany({ where: { id: { in: p.sites } }, data: { pinned: p.pinned } });
      if (p.contents.length) await prisma.content.updateMany({ where: { id: { in: p.contents } }, data: { pinned: p.pinned } });
      const [s, c] = await Promise.all([withLinks(p.sites), prisma.content.findMany({ where: { id: { in: p.contents } } }).then((r) => r.map(contentDTO))]);
      return { result: { done: s.length + c.length, pinned: p.pinned }, text: `已${p.pinned ? "置顶" : "取消置顶"} ${s.length + c.length} 个书签`, cards: [{ type: "items", sites: s.slice(0, 12), contents: c.slice(0, 12) }], effects: [...s.map((item) => ({ type: "site" as const, item })), ...c.map((item) => ({ type: "content" as const, item }))] };
    }
    case "delete": {
      const p = payload as { sites: string[]; contents: string[] };
      const custom = [...(await prisma.site.findMany({ where: { id: { in: p.sites }, iconCustom: true }, select: { iconFile: true } })), ...(await prisma.content.findMany({ where: { id: { in: p.contents }, iconCustom: true }, select: { iconFile: true } }))];
      const [a, b] = await prisma.$transaction([prisma.site.deleteMany({ where: { id: { in: p.sites } } }), prisma.content.deleteMany({ where: { id: { in: p.contents } } })]);
      for (const f of custom) await removeIconFile(f.iconFile);
      const effects: AgentEffect[] = [];
      if (p.sites.length) effects.push({ type: "remove", kind: "site", ids: p.sites });
      if (p.contents.length) effects.push({ type: "remove", kind: "content", ids: p.contents });
      return { result: { deleted: a.count + b.count }, text: `已删除 ${a.count + b.count} 个书签`, effects };
    }
    case "delete_category": {
      const p = payload as { id: string; name: string; kind: "site" | "content" };
      await prisma.category.delete({ where: { id: p.id } }).catch(() => null);
      return { result: { deleted: p.name }, text: `已删除分类「${p.name}」`, effects: [{ type: "categories", items: await loadCategories() }, { type: "reload", lists: [p.kind] }] };
    }
    case "delete_monitors": {
      const p = payload as { ids: string[] };
      const r = await prisma.monitor.deleteMany({ where: { id: { in: p.ids } } });
      return { result: { deleted: r.count }, text: `已删除 ${r.count} 个监控`, effects: [{ type: "remove", kind: "monitor", ids: p.ids }] };
    }
    case "restore": {
      const p = payload as { key: string };
      const st = await restoreBackup(p.key);
      return { result: st, text: `已恢复：${st.sites} 个站点、${st.contents} 条收藏、${st.monitors} 个监控`, effects: [{ type: "reload", lists: ["category", "site", "content"] }] };
    }
    case "settings": {
      const patch = payload as Record<string, unknown>;
      const s = await saveSettings(patch);
      return { result: { saved: Object.keys(patch) }, text: "设置已保存", cards: [{ type: "settings", rows: settingRows(patch) }], effects: [{ type: "flags", siteFailover: s.siteFailover, publicMonitors: s.publicMonitors }] };
    }
    case "import": {
      const p = payload as { token: string };
      const job = startImport(p.token, { ai: !!opts.ai });
      return { result: { job: job.id }, text: "正在导入…", cards: [{ type: "import_job", jobId: job.id, total: job.total }] };
    }
  }
  return { result: { error: "未知操作" } };
}

