import "server-only";
import { randomBytes } from "node:crypto";
import { prisma } from "./db";
import { chatJSON } from "./ai";
import { getSettings } from "./settings";
import { guessContentType } from "./bookmarks";
import { backfillIcons } from "./icons";
import { categoryFor, parseNetscape, urlKey, type ParsedBookmark } from "./netscape";
import { clip, domainOf, nameFromUrl, normalizeUrl } from "./utils";
import { titleFromUrl } from "./bookmarks";

/*
 * 导入浏览器书签 (v0.5.0). Two steps:
 *  1. preview(html) parses the file, removes duplicates (normalised URL, against every site / backup link / content
 *     and inside the file), maps folders to categories and classifies 站点 vs 内容 by rules; the parsed rows are kept
 *     in memory for 30 minutes under a token.
 *  2. start(token, { ai }) runs in the background: optional AI classification (batches), missing categories,
 *     then createMany in batches of 500 — no page is fetched per bookmark (thousands of items stay fast);
 *     icons are filled in afterwards by the icon backfill.
 */

export type Kind = "site" | "content";
interface Row { url: string; title: string; cat: string | null; kind: Kind; hinted: boolean; addDate?: number }

export interface ImportPreview {
  token: string;
  total: number;
  fresh: number;
  duplicates: number;
  invalid: number;
  sites: number;
  contents: number;
  categories: { name: string; kind: Kind; count: number; exists: boolean }[];
  aiAvailable: boolean;
}

export interface ImportJob {
  id: string;
  phase: "classify" | "write" | "done" | "error";
  done: number;
  total: number;
  created: { sites: number; contents: number; categories: number };
  usedAi: boolean;
  error?: string;
  startedAt: number;
  finishedAt?: number;
}

type Store = { previews: Map<string, { rows: Row[]; at: number; preview: ImportPreview }>; jobs: Map<string, ImportJob> };
const g = globalThis as unknown as { __noctaImport?: Store };
const store = () => (g.__noctaImport ??= { previews: new Map(), jobs: new Map() });
const TTL = 30 * 60_000;
const gc = () => {
  const now = Date.now();
  for (const [k, v] of store().previews) if (now - v.at > TTL) store().previews.delete(k);
  for (const [k, v] of store().jobs) if (v.finishedAt && now - v.finishedAt > TTL) store().jobs.delete(k);
};

export const MAX_IMPORT_BYTES = 30 * 1024 * 1024;
export const MAX_IMPORT_ITEMS = 50_000;

const CONTENT_FOLDER = /(文章|阅读|稍后|待读|博客|教程|笔记|视频|论文|read|article|blog|tutorial|paper|video|later)/i;

/** 站点 vs 内容 by rules: our own export says it; known content URL shapes; short paths are sites */
export function ruleKind(b: { url: string; path: string[]; kindHint?: Kind }): Kind {
  if (b.kindHint) return b.kindHint;
  const u = new URL(b.url);
  if (guessContentType(u) !== "article") return "content";
  const segs = u.pathname.split("/").filter(Boolean);
  if (!segs.length && !u.search) return "site";
  if (b.path.some((p) => CONTENT_FOLDER.test(p))) return "content";
  if (segs.length === 1 && !u.search && segs[0].length <= 24 && !/\.(html?|php|aspx?|pdf)$/i.test(segs[0]) && !/\d{4,}/.test(segs[0])) return "site";
  return "content";
}

async function existingKeys() {
  const [s, l, c] = await Promise.all([
    prisma.site.findMany({ select: { url: true } }),
    prisma.siteLink.findMany({ select: { url: true } }),
    prisma.content.findMany({ select: { url: true } }),
  ]);
  return new Set([...s, ...l, ...c].map((x) => urlKey(x.url)));
}

export async function preview(html: string): Promise<ImportPreview> {
  gc();
  const parsed = parseNetscape(html);
  if (!parsed.isBookmarkFile || !parsed.items.length) throw new Error(parsed.isBookmarkFile ? "文件里没有书签" : "不是浏览器导出的书签文件（HTML）");
  if (parsed.items.length > MAX_IMPORT_ITEMS) throw new Error(`书签太多（${parsed.items.length}），一次最多 ${MAX_IMPORT_ITEMS} 条`);
  const seen = await existingKeys();
  const rows: Row[] = [];
  let duplicates = 0, invalid = 0;
  for (const b of parsed.items) {
    const u = normalizeUrl(b.url);
    if (!u) {
      invalid++;
      continue;
    }
    const key = urlKey(u.toString());
    if (seen.has(key)) {
      duplicates++;
      continue;
    }
    seen.add(key);
    rows.push(toRow({ ...b, url: u.toString() }));
  }
  const cats = await prisma.category.findMany({ select: { kind: true, name: true } });
  const have = new Set(cats.map((c) => `${c.kind}\u0000${c.name}`));
  const byCat = new Map<string, { name: string; kind: Kind; count: number; exists: boolean }>();
  for (const r of rows) {
    if (!r.cat) continue;
    const k = `${r.kind}\u0000${r.cat}`;
    const e = byCat.get(k) ?? { name: r.cat, kind: r.kind, count: 0, exists: have.has(k) };
    e.count++;
    byCat.set(k, e);
  }
  const token = randomBytes(12).toString("base64url");
  const out: ImportPreview = {
    token,
    total: parsed.items.length,
    fresh: rows.length,
    duplicates,
    invalid,
    sites: rows.filter((r) => r.kind === "site").length,
    contents: rows.filter((r) => r.kind === "content").length,
    categories: [...byCat.values()].sort((a, b) => (a.kind === b.kind ? b.count - a.count : a.kind === "site" ? -1 : 1)),
    aiAvailable: (await getSettings()).aiEnabled,
  };
  store().previews.set(token, { rows, at: Date.now(), preview: out });
  return out;
}

function toRow(b: ParsedBookmark): Row {
  return { url: b.url, title: clip(b.title, 200), cat: categoryFor(b.path), kind: ruleKind(b), hinted: !!b.kindHint, addDate: b.addDate };
}

export const getPreview = (token: string) => store().previews.get(token)?.preview ?? null;
export const getJob = (id: string) => store().jobs.get(id) ?? null;

/** AI: which rows are 站点 (a whole website / tool) and which are 内容 (one article / video / post) */
async function aiKinds(rows: Row[], job: ImportJob) {
  const todo = rows.filter((r) => !r.hinted);
  const BATCH = 60;
  const batches: Row[][] = [];
  for (let i = 0; i < todo.length; i += BATCH) batches.push(todo.slice(i, i + BATCH));
  let ok = 0;
  const worker = async () => {
    for (let b = batches.shift(); b; b = batches.shift()) {
      const list = b.map((r, i) => `${i + 1}. ${clip(r.title, 60)} | ${r.url.slice(0, 120)}`).join("\n");
      const out = await chatJSON<{ sites?: number[] }>(
        "你在整理浏览器书签。判断每一条是「站点」（一个网站、工具或服务的入口，以后会反复打开）还是「内容」（一篇文章、视频、帖子、仓库等具体页面）。输出 JSON：{\"sites\":[站点的序号]}，没列出的都算内容。",
        list,
        400,
      );
      if (out && Array.isArray(out.sites)) {
        const s = new Set(out.sites.map(Number));
        b.forEach((r, i) => (r.kind = s.has(i + 1) ? "site" : "content"));
        ok++;
      }
      job.done += b.length;
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return ok > 0;
}

export function start(token: string, opts: { ai?: boolean } = {}): ImportJob {
  gc();
  const p = store().previews.get(token);
  if (!p) throw new Error("预览已过期，请重新选择文件");
  store().previews.delete(token); // one run per preview
  const job: ImportJob = { id: randomBytes(8).toString("base64url"), phase: "write", done: 0, total: p.rows.length, created: { sites: 0, contents: 0, categories: 0 }, usedAi: false, startedAt: Date.now() };
  store().jobs.set(job.id, job);
  void run(p.rows, job, !!opts.ai).catch((e) => {
    job.phase = "error";
    job.error = e instanceof Error ? e.message : String(e);
    job.finishedAt = Date.now();
    console.error("[nocta] import failed", e);
  });
  return job;
}

async function run(rows: Row[], job: ImportJob, ai: boolean) {
  if (ai && (await getSettings()).aiEnabled && rows.some((r) => !r.hinted)) {
    job.phase = "classify";
    job.usedAi = await aiKinds(rows, job);
    job.done = 0;
  }
  job.phase = "write";
  // categories (one level; created in file order after the existing ones)
  const cats = await prisma.category.findMany();
  const id = new Map(cats.map((c) => [`${c.kind}\u0000${c.name}`, c.id]));
  const next: Record<Kind, number> = { site: 0, content: 0 };
  for (const c of cats) next[c.kind as Kind] = Math.max(next[c.kind as Kind], c.sort + 1);
  const missing: { kind: Kind; name: string; sort: number; icon: string }[] = [];
  for (const r of rows) {
    if (!r.cat) continue;
    const k = `${r.kind}\u0000${r.cat}`;
    if (id.has(k)) continue;
    id.set(k, "");
    missing.push({ kind: r.kind, name: r.cat, sort: next[r.kind]++, icon: "folder" });
  }
  if (missing.length) {
    await prisma.category.createMany({ data: missing });
    for (const c of await prisma.category.findMany({ where: { name: { in: missing.map((m) => m.name) } } })) id.set(`${c.kind}\u0000${c.name}`, c.id);
    job.created.categories = missing.length;
  }
  const catId = (r: Row) => (r.cat ? id.get(`${r.kind}\u0000${r.cat}`) || null : null);
  const now = Date.now();
  const when = (r: Row) => new Date(r.addDate && r.addDate > 0 && r.addDate < now ? r.addDate : now);

  const sites = rows.filter((r) => r.kind === "site");
  const contents = rows.filter((r) => r.kind === "content");
  const [maxS, minC] = await Promise.all([prisma.site.aggregate({ _max: { sort: true } }), prisma.content.aggregate({ _min: { sort: true } })]);
  let sSort = (maxS._max.sort ?? 0) + 1024;
  let cSort = (minC._min.sort ?? 1024) - 1024 * contents.length; // the file's order, above the existing ones
  const B = 500;
  for (let i = 0; i < sites.length; i += B) {
    const part = sites.slice(i, i + B);
    await prisma.site.createMany({
      data: part.map((r) => ({ name: clip(r.title || nameFromUrl(r.url), 40), url: r.url, categoryId: catId(r), sort: (sSort += 1024) - 1024, createdAt: when(r) })),
    });
    job.done += part.length;
    job.created.sites += part.length;
  }
  for (let i = 0; i < contents.length; i += B) {
    const part = contents.slice(i, i + B);
    await prisma.content.createMany({
      data: part.map((r) => {
        const u = new URL(r.url);
        return { title: clip(r.title || titleFromUrl(u), 200), url: r.url, domain: domainOf(r.url), type: guessContentType(u), categoryId: catId(r), sort: (cSort += 1024) - 1024, createdAt: when(r) };
      }),
    });
    job.done += part.length;
    job.created.contents += part.length;
  }
  job.phase = "done";
  job.finishedAt = Date.now();
  console.log(`[nocta] import: ${job.created.sites} sites, ${job.created.contents} contents, ${job.created.categories} categories (${job.finishedAt - job.startedAt} ms)`);
  setTimeout(() => void backfillIcons(), 500);
}
