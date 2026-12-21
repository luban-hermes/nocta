import "server-only";
import type { Category, Content, Site } from "@prisma/client";
import { prisma } from "./db";
import { chatJSON } from "./ai";
import { fetchMeta, type PageMeta } from "./metadata";
import { refreshIcon } from "./icons";
import { cacheCover } from "./covers";
import { urlKey } from "./netscape";
import { clip, domainOf, joinTags, nameFromUrl, normalizeUrl } from "./utils";
import { classifyByMeta, classifyByUrl, combine, SURE, type Kind, type Verdict } from "./classify";

export const DEFAULT_CATEGORIES = {
  site: [
    { name: "常用", icon: "star" },
    { name: "开发", icon: "code" },
    { name: "设计", icon: "palette" },
    { name: "AI 工具", icon: "sparkles" },
    { name: "影音", icon: "play" },
  ],
  content: [
    { name: "文章", icon: "file-text" },
    { name: "视频", icon: "play" },
    { name: "仓库", icon: "git-branch" },
    { name: "帖子", icon: "message-square-quote" },
    { name: "稍后读", icon: "clock" },
  ],
} as const;

/**
 * create the default categories the first time the app starts (idempotent). A kind that already
 * has items is left alone, so categories the admin deleted on purpose do not come back on restart.
 */
export async function ensureDefaultCategories() {
  for (const kind of ["site", "content"] as const) {
    const n = await prisma.category.count({ where: { kind } });
    if (n > 0) continue;
    const items = kind === "site" ? await prisma.site.count() : await prisma.content.count();
    if (items > 0) continue;
    await prisma.category.createMany({
      data: DEFAULT_CATEGORIES[kind].map((c, i) => ({ kind, name: c.name, icon: c.icon, sort: i })),
    });
  }
}

/* ---------------- rule-based classification (used when no AI key, or AI fails) ---------------- */

const SITE_RULES: [RegExp, string][] = [
  [/(openai|chatgpt|claude|anthropic|deepseek|kimi|moonshot|tongyi|qwen|gemini|perplexity|huggingface|midjourney|poe\.com|doubao|zhipu|chatglm|ollama|cursor\.)/i, "AI 工具"],
  [/(figma|dribbble|behance|sketch|framer|canva|pinterest|unsplash|iconfont|fonts\.google|coolors|spline|mobbin|pixso|zcool|huaban)/i, "设计"],
  [/(github|gitlab|gitee|stackoverflow|npmjs|vercel|netlify|cloudflare|docker|mdn|developer\.|devdocs|leetcode|juejin|segmentfault|csdn|v2ex|nextjs|react\.dev|vuejs|tailwind|supabase|railway|codepen|jsfiddle|regex101|crates\.io|pypi)/i, "开发"],
  [/(youtube|youtu\.be|bilibili|netflix|spotify|music\.|douyin|tiktok|twitch|vimeo|iqiyi|youku|v\.qq|disneyplus|primevideo|soundcloud|ximalaya)/i, "影音"],
];

export type ContentType = "article" | "video" | "repo" | "post";
const TYPE_CATEGORY: Record<ContentType, string> = { article: "文章", video: "视频", repo: "仓库", post: "帖子" };

export function guessContentType(u: URL, meta?: Partial<PageMeta>): ContentType {
  const h = u.hostname.replace(/^www\./, "");
  const parts = u.pathname.split("/").filter(Boolean);
  if (/youtube\.com|youtu\.be|bilibili\.com|vimeo\.com|v\.qq\.com|douyin\.com|tiktok\.com|ixigua\.com/.test(h) || /video/.test(meta?.type ?? "")) return "video";
  if (/^(github\.com|gitlab\.com|gitee\.com|codeberg\.org)$/.test(h) && parts.length >= 2) return "repo";
  if (/^(x\.com|twitter\.com|weibo\.com|v2ex\.com|reddit\.com|news\.ycombinator\.com|mastodon|threads\.net|bsky\.app)/.test(h) || (h === "zhihu.com" && parts[0] === "question")) return "post";
  return "article";
}

export function guessSiteCategory(u: URL) {
  const h = u.hostname;
  for (const [re, name] of SITE_RULES) if (re.test(h)) return name;
  return "常用";
}

const STOP = new Set(["the", "and", "for", "with", "how", "you", "your", "are", "this", "that", "from", "what", "why", "into", "use", "using", "www", "com", "html"]);
function ruleTags(meta: Partial<PageMeta>, u: URL, type: ContentType): string[] {
  const tags = new Set<string>();
  const words = `${meta.title ?? ""} ${meta.description ?? ""}`.match(/[A-Za-z][A-Za-z0-9+.#-]{2,20}/g) ?? [];
  const freq = new Map<string, number>();
  for (const w of words) {
    const k = w.replace(/[.]+$/, "");
    if (STOP.has(k.toLowerCase())) continue;
    freq.set(k, (freq.get(k) ?? 0) + (/^[A-Z]/.test(k) ? 2 : 1));
  }
  [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).forEach(([w]) => tags.add(w));
  if (type === "repo") tags.add("开源");
  if (type === "video") tags.add("视频");
  const site = u.hostname.replace(/^www\./, "").split(".")[0];
  if (tags.size < 2 && site && !/^\d+$/.test(site)) tags.add(site);
  return [...tags].slice(0, 4);
}

function ruleSummary(meta: Partial<PageMeta>) {
  return clip(meta.description || "", 140);
}

/* ---------------- AI classification ---------------- */

interface AiSite { name?: string; category?: string; description?: string }
interface AiContent { title?: string; category?: string; tags?: string[]; summary?: string; type?: ContentType }

async function aiForSite(u: URL, meta: PageMeta, cats: Category[]): Promise<AiSite | null> {
  return chatJSON<AiSite>(
    `你是书签导航站的整理助手。根据网站信息，给出简短中文站点名（≤12字，优先使用品牌名）、一句话中文描述（≤40字），并从给定分类中选一个最合适的。` +
      `输出 JSON：{"name":string,"description":string,"category":string}`,
    `分类：${cats.map((c) => c.name).join("、")}\nURL：${u}\n标题：${meta.title}\n描述：${meta.description}\n站点名：${meta.siteName}`,
    300,
  );
}

async function aiForContent(u: URL, meta: PageMeta, cats: Category[]): Promise<AiContent | null> {
  return chatJSON<AiContent>(
    `你是收藏夹整理助手。阅读网页信息，输出：title（保留原标题，过长可精简），type（article/video/repo/post 之一），` +
      `category（从给定分类中选一个），tags（2-4 个中文或技术名词短标签），summary（中文摘要，2 句话，≤90 字，说清讲了什么、对读者有什么用）。` +
      `输出 JSON：{"title":string,"type":string,"category":string,"tags":string[],"summary":string}`,
    `分类：${cats.map((c) => c.name).join("、")}\nURL：${u}\n标题：${meta.title}\n描述：${meta.description}\n正文片段：${meta.text.slice(0, 1500)}`,
    500,
  );
}

const pickCat = (cats: Category[], name: string | undefined, fallback: string) =>
  cats.find((c) => c.name === name) ?? cats.find((c) => c.name === fallback) ?? cats[0] ?? null;

/* ---------------- public API ---------------- */

/** cache the icon right away, but never let a slow icon host hold up the add for more than ~7s */
function withIcon(kind: "site", id: string, meta?: PageMeta): Promise<Site | null>;
function withIcon(kind: "content", id: string, meta?: PageMeta): Promise<Content | null>;
async function withIcon(kind: "site" | "content", id: string, meta?: PageMeta) {
  const job = refreshIcon(kind, id, meta).catch(() => null);
  return Promise.race([job, new Promise<null>((res) => setTimeout(() => res(null), 7000))]);
}

export async function createSiteFromUrl(u: URL, opts: { name?: string; categoryId?: string; title?: string; meta?: PageMeta } = {}) {
  const meta = opts.meta ?? (await fetchMeta(u.toString()));
  const cats = await prisma.category.findMany({ where: { kind: "site" }, orderBy: { sort: "asc" } });
  const ai = await aiForSite(u, meta, cats);
  const cat = opts.categoryId ? cats.find((c) => c.id === opts.categoryId) ?? null : pickCat(cats, ai?.category, guessSiteCategory(u));
  const brandOf = (t: string) => t.split(/\s[-|–—·]\s|[|｜]/)[0].trim();
  const brand = meta.siteName || brandOf(meta.title) || brandOf(opts.title ?? "");
  const max = await prisma.site.aggregate({ _max: { sort: true } });
  const created = await prisma.site.create({
    data: {
      sort: (max._max.sort ?? 0) + 1024, // gaps leave room for single-row reorders (v0.4.0)
      name: clip(opts.name || ai?.name || brand || nameFromUrl(u.toString()), 40),
      url: u.toString(),
      description: clip(ai?.description || meta.description || "", 200),
      favicon: meta.favicon,
      categoryId: cat?.id ?? null,
    },
  });
  const site = (await withIcon("site", created.id, meta)) ?? created;
  return { site, usedAi: !!ai, fetched: meta.ok };
}

/** when the page cannot be read: "GitHub · vercel/next.js" instead of the raw URL (v0.5.0) */
export function titleFromUrl(u: URL) {
  const segs = u.pathname.split("/").filter(Boolean).map((x) => {
    try {
      return decodeURIComponent(x);
    } catch {
      return x;
    }
  });
  const tail = segs.slice(-2).join("/").replace(/\.(html?|php|aspx?)$/i, "");
  return tail ? `${nameFromUrl(u.toString())} · ${clip(tail, 48)}` : nameFromUrl(u.toString());
}

export async function createContentFromUrl(u: URL, opts: { categoryId?: string; title?: string; meta?: PageMeta } = {}) {
  const meta = opts.meta ?? (await fetchMeta(u.toString()));
  const cats = await prisma.category.findMany({ where: { kind: "content" }, orderBy: { sort: "asc" } });
  const ai = await aiForContent(u, meta, cats);
  const ruleType = guessContentType(u, meta);
  // URL patterns (YouTube, GitHub repo …) are more reliable than the model for the type
  const type: ContentType = ruleType !== "article" ? ruleType : ai?.type && ai.type in TYPE_CATEGORY ? ai.type : ruleType;
  const cat = opts.categoryId ? cats.find((c) => c.id === opts.categoryId) ?? null : pickCat(cats, ai?.category, TYPE_CATEGORY[type]);
  const min = await prisma.content.aggregate({ _min: { sort: true } });
  const created = await prisma.content.create({
    data: {
      sort: (min._min.sort ?? 1024) - 1024, // newest first; gaps leave room for single-row reorders (v0.4.0)
      url: u.toString(),
      title: clip(ai?.title || meta.title || opts.title || titleFromUrl(u), 200),
      summary: clip(ai?.summary || ruleSummary(meta), 300),
      aiSummary: !!ai?.summary,
      cover: meta.image,
      favicon: meta.favicon,
      domain: domainOf(u.toString()),
      type,
      tags: joinTags(ai?.tags?.length ? ai.tags : ruleTags(meta, u, type)),
      categoryId: cat?.id ?? null,
    },
  });
  if (created.cover) void cacheCover(created.id).catch(() => {});
  // the icon belongs to the site, so a content page uses the homepage's icon set unless the page itself declares some
  const content = (await withIcon("content", created.id, meta.icons?.length ? meta : undefined)) ?? created;
  return { content, usedAi: !!ai, fetched: meta.ok };
}

/**
 * 站点 or 收藏 (v0.6.0): URL rules → page metadata → AI → the rules' lean (站点 when nothing leans).
 * Returns the fetched metadata too so the caller doesn't fetch the page twice.
 */
export async function autoKind(u: URL, meta?: PageMeta): Promise<Verdict & { meta?: PageMeta }> {
  const rule = classifyByUrl(u);
  if (rule.conf >= SURE) return { ...rule, meta };
  const m = meta ?? (await fetchMeta(u.toString()));
  const v = combine(rule, m.ok ? classifyByMeta(m) : null);
  if (v) return { ...v, meta: m };
  const ai = await chatJSON<{ kind?: string }>(
    "判断这个网址适合作为书签导航里的「站点」(site：网站/工具/产品的入口、首页、控制台、文档首页) 还是「收藏内容」(content：一篇具体的文章、视频、帖子、问答、代码仓库)。输出 JSON：{\"kind\":\"site\"|\"content\"}",
    `URL：${u}\n标题：${m.title}\n站点名：${m.siteName}\nog:type：${m.type}\n描述：${m.description}\n正文片段：${m.text.slice(0, 600)}`,
    60,
  );
  if (ai?.kind === "site" || ai?.kind === "content") return { kind: ai.kind as Kind, conf: 0.75, why: "ai", meta: m };
  return { kind: rule.conf >= 0.55 ? rule.kind : "site", conf: rule.conf, why: `${rule.why} (fallback)`, meta: m };
}

/**
 * v0.6.4: an address typed without http(s):// is tried as https first; self-hosted apps on a port
 * (192.168.1.5:3000, grafana.lan:3000) often speak plain http only — when https cannot connect at all,
 * http is tried and kept if it answers. Explicit schemes are never changed.
 */
export async function resolveTyped(raw: string): Promise<{ u: URL; meta: PageMeta } | null> {
  const u = normalizeUrl(raw);
  if (!u) return null;
  const meta = await fetchMeta(u.toString());
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw.trim()) || u.protocol !== "https:" || meta.ok || !meta.error) return { u, meta };
  if (/^blocked|内网|无法解析|域名无法解析|只支持/.test(meta.error)) return { u, meta };
  const h = new URL(u.toString());
  h.protocol = "http:";
  const m2 = await fetchMeta(h.toString());
  return !m2.error || /^blocked/.test(m2.error) ? { u: h, meta: m2 } : { u, meta };
}

export async function addByUrl(raw: string, force?: "site" | "content", hint: { title?: string; categoryId?: string } = {}) {
  const typed = await resolveTyped(raw);
  if (!typed) throw new Error("这不是一个有效的网址");
  const u = typed.u;
  const auto = force ? null : await autoKind(u, typed.meta);
  const kind = force ?? auto!.kind;
  const meta = auto?.meta ?? typed.meta;
  const title = clip(hint.title ?? "", 200) || undefined;
  if (kind === "site") {
    const r = await createSiteFromUrl(u, { title, categoryId: hint.categoryId, meta });
    return { kind: "site" as const, ...r };
  }
  const r = await createContentFromUrl(u, { title, categoryId: hint.categoryId, meta });
  return { kind: "content" as const, ...r };
}

/** an existing site (primary or backup link) or content with the same normalised URL (v0.5.0) */
export async function findByUrl(raw: string): Promise<{ kind: "site"; id: string } | { kind: "content"; id: string } | null> {
  const u = normalizeUrl(raw);
  if (!u) return null;
  const key = urlKey(u.toString());
  const host = u.hostname.replace(/^www\./, "");
  const [s, l, c] = await Promise.all([
    prisma.site.findMany({ where: { url: { contains: host } }, select: { id: true, url: true } }),
    prisma.siteLink.findMany({ where: { url: { contains: host } }, select: { siteId: true, url: true } }),
    prisma.content.findMany({ where: { url: { contains: host } }, select: { id: true, url: true } }),
  ]);
  const site = s.find((x) => urlKey(x.url) === key)?.id ?? l.find((x) => urlKey(x.url) === key)?.siteId;
  if (site) return { kind: "site", id: site };
  const content = c.find((x) => urlKey(x.url) === key)?.id;
  return content ? { kind: "content", id: content } : null;
}
