import "server-only";
import { adminFetch as safeFetch, fetchErrorReason } from "./ssrf";
import { clip, domainOf } from "./utils";

export interface IconCandidate { url: string; score: number }

export interface PageMeta {
  url: string;
  title: string;
  description: string;
  image: string;
  favicon: string;
  siteName: string;
  type: string; // og:type
  /** article:published_time / datePublished (v0.6.0 classifier) */
  published?: string;
  /** JSON-LD @type values (v0.6.0 classifier) */
  ldTypes?: string[];
  text: string; // a little body text for the AI
  /** every icon the page declares (apple-touch-icon, <link rel=icon>, manifest), best first */
  icons?: IconCandidate[];
  manifest?: string;
  ok: boolean;
  error?: string;
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
export function decodeEntities(s: string) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z#0-9]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag))) out[m[1].toLowerCase()] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? "");
  return out;
}

function ldTypes(head: string): string[] {
  const out = new Set<string>();
  for (const m of head.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi))
    for (const t of m[1].matchAll(/"@type"\s*:\s*(\[[^\]]*\]|"[^"]+")/g))
      for (const x of t[1].matchAll(/"([^"]+)"/g)) out.add(x[1]);
  return [...out].slice(0, 12);
}

const isData = (u: string) => /^\s*data:image\//i.test(u);

export function parseHtml(html: string, baseUrl: string): Omit<PageMeta, "ok" | "url"> {
  const head = html.slice(0, 300_000);
  const meta: Record<string, string> = {};
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const key = (a.property || a.name || a.itemprop || "").toLowerCase();
    if (key && a.content && !(key in meta)) meta[key] = a.content.trim();
  }
  const icons: { href: string; score: number }[] = [];
  let manifest = "";
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const rel = (a.rel || "").toLowerCase();
    if (rel.split(/\s+/).includes("manifest") && a.href) manifest = a.href;
    if (!a.href || !/icon/.test(rel) || /mask-icon/.test(rel)) continue;
    const size = Math.max(...(a.sizes || "").split(/\s+/).map((x) => Number(x.split(/x/i)[0]) || 0), 0) || (rel.includes("apple-touch") ? 180 : 16);
    // v0.6.3: inline data: icons are kept (decoded locally later); oversized ones are dropped here
    if (/^\s*data:/i.test(a.href) && (!/^\s*data:image\//i.test(a.href) || a.href.length > 3_000_000)) continue;
    const svg = a.type?.includes("svg") || /\.svg(\?|$)/i.test(a.href) || /^\s*data:image\/svg/i.test(a.href);
    icons.push({ href: a.href, score: svg ? 400 : size });
  }
  // <base href> changes how relative hrefs resolve (some appliance UIs use it)
  const baseHref = head.match(/<base\b[^>]*\bhref\s*=\s*["']?([^"'\s>]+)/i)?.[1];
  let base = baseUrl;
  try {
    if (baseHref) base = new URL(decodeEntities(baseHref), baseUrl).toString();
  } catch {}
  const abs = (u: string) => {
    if (!u) return "";
    try {
      if (/^\s*data:/i.test(u)) return "";
      const r = new URL(u, base);
      return r.protocol === "http:" || r.protocol === "https:" ? r.toString() : "";
    } catch {
      return "";
    }
  };
  const titleTag = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "";
  icons.sort((a, b) => b.score - a.score);
  const origin = new URL(baseUrl).origin;
  const body = html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<(script|style)[\s\S]*$/i, " ")
    .replace(/<[^>]+>/g, " ");
  return {
    title: clip(decodeEntities(meta["og:title"] || meta["twitter:title"] || titleTag || ""), 200),
    description: clip(decodeEntities(meta["og:description"] || meta["description"] || meta["twitter:description"] || ""), 500),
    image: abs(meta["og:image"] || meta["og:image:url"] || meta["twitter:image"] || meta["twitter:image:src"] || ""),
    favicon: abs(icons.find((i) => !isData(i.href))?.href || "") || `${origin}/favicon.ico`,
    icons: icons.map((i) => ({ url: isData(i.href) ? i.href.trim() : abs(i.href), score: i.score })).filter((i) => i.url),
    manifest: abs(manifest),
    siteName: clip(decodeEntities(meta["og:site_name"] || meta["application-name"] || ""), 80),
    type: (meta["og:type"] || "").toLowerCase(),
    published: meta["article:published_time"] || meta["og:published_time"] || meta["datepublished"] || (head.match(/"datePublished"\s*:\s*"([^"]+)"/)?.[1] ?? ""),
    ldTypes: ldTypes(head),
    text: clip(decodeEntities(body), 2000),
  };
}

const OEMBED: [RegExp, (u: string) => string][] = [
  [/(^|\.)youtube\.com$|^youtu\.be$/, (u) => `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(u)}`],
  [/(^|\.)vimeo\.com$/, (u) => `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(u)}`],
];

/** video sites often hide metadata from bots; their oEmbed endpoints don't */
async function oembed(url: string): Promise<Partial<PageMeta> | null> {
  const host = new URL(url).hostname.replace(/^www\.|^m\./, "");
  const hit = OEMBED.find(([re]) => re.test(host));
  if (!hit) return null;
  try {
    const r = await safeFetch(hit[1](url), { timeoutMs: 6000, headers: { accept: "application/json" } });
    if (r.status >= 400) return null;
    const j = JSON.parse(r.text) as { title?: string; author_name?: string; thumbnail_url?: string; provider_name?: string };
    return { title: j.title ?? "", image: j.thumbnail_url ?? "", siteName: j.provider_name ?? "", description: j.author_name ? `${j.provider_name ?? ""} · ${j.author_name}` : "", type: "video" };
  } catch {
    return null;
  }
}

/** fetch a page's title / description / og:image / favicon with timeout + SSRF guard */
export async function fetchMeta(url: string): Promise<PageMeta> {
  const [page, oe] = await Promise.all([fetchPage(url), oembed(url)]);
  if (!oe) return page;
  return { ...page, title: oe.title || page.title, image: oe.image || page.image, siteName: oe.siteName || page.siteName, description: page.description || oe.description || "", type: "video", ok: page.ok || !!oe.title, error: oe.title ? undefined : page.error };
}

const BLOCKED_TITLE =
  /^(just a moment|attention required|access denied|forbidden|403 forbidden|404 not found|error|robot check|are you a robot\??|security check|captcha|one more step|请稍候|安全验证|人机验证|验证码|出错啦|访问受限|访问被拒绝|页面不存在)[\s.!！…]*($|[|_\-–—:：])|(^|[_\s-])(验证码|captcha)([_\s-]|$)|出错啦/i;

/**
 * v0.6.4: self-hosted apps whose address answers with JSON / plain text (an API root such as CLIProxyAPI's `/`)
 * have no <head>; their web UI lives on another path. Tried in this order, same origin only, first HTML page
 * that has a title or declares an icon wins.
 */
export const UI_PATHS = ["/management.html", "/index.html", "/ui/", "/web/", "/admin/", "/dashboard/", "/app/", "/login"];

const isHtml = (ct: string, text: string) => /html|xhtml/i.test(ct) || (!/json|javascript|css/i.test(ct) && /^\s*(<!--[\s\S]*?-->\s*)*<(!doctype\s+html|html|head)\b/i.test(text));

/** a readable name from a JSON API root: {"name": …} / {"title": …} / {"message": "CLI Proxy API Server"} … */
export function titleFromJson(text: string): string {
  let j: unknown;
  try {
    j = JSON.parse(text.slice(0, 64 * 1024));
  } catch {
    return "";
  }
  if (!j || typeof j !== "object" || Array.isArray(j)) return "";
  const o = j as Record<string, unknown>;
  const JUNK = /^(ok|success|succeeded|true|false|healthy|running|alive|up|pong|hello|hello world|welcome|not found|unauthorized|forbidden|error|null|undefined)[.!]?$/i;
  for (const k of ["title", "name", "app_name", "appName", "application", "app", "service", "product", "server", "message", "msg", "description"]) {
    const v = o[k];
    if (typeof v !== "string") continue;
    const t = v.trim().replace(/\s+/g, " ");
    if (t.length < 2 || t.length > 80 || JUNK.test(t) || /^[a-z]+:\/\//i.test(t) || /^[\d\s.:-]+$/.test(t)) continue;
    return t;
  }
  return "";
}

type Fetched = Awaited<ReturnType<typeof safeFetch>>;

async function uiPage(origin: string): Promise<{ res: Fetched; parsed: ReturnType<typeof parseHtml> } | null> {
  const tries = await Promise.all(
    UI_PATHS.map(async (p) => {
      try {
        const r = await safeFetch(origin + p, { timeoutMs: 5000, maxBytes: 512 * 1024, sameHostRetry: true });
        if (r.status >= 400 || new URL(r.url).origin !== origin) return null;
        const ct = r.headers.get("content-type") ?? "";
        if (!isHtml(ct, r.text)) return null;
        const parsed = parseHtml(r.text, r.url);
        if (!parsed.title.trim() && !parsed.icons?.length) return null;
        if (BLOCKED_TITLE.test(parsed.title.trim())) return null;
        return { res: r, parsed };
      } catch {
        return null;
      }
    }),
  );
  return tries.find(Boolean) ?? null;
}

async function fetchPage(url: string): Promise<PageMeta> {
  try {
    const res = await safeFetch(url, { timeoutMs: 8000, sameHostRetry: true });
    const ct = res.headers.get("content-type") ?? "";
    if (!/html|xml/i.test(ct) && !/^\s*</.test(res.text)) {
      const origin = new URL(res.url).origin;
      const base = { url: res.url, description: "", image: "", siteName: "", type: "", text: "", ok: res.status < 400 };
      if (/image\//.test(ct)) return { ...base, title: domainOf(res.url), image: res.url, favicon: `${origin}/favicon.ico` };
      // JSON / text API root: name from the JSON, icon + title from the app's web UI page (v0.6.4)
      const ui = await uiPage(origin);
      const jsonTitle = /json/i.test(ct) || /^\s*\{/.test(res.text) ? titleFromJson(res.text) : "";
      if (ui) {
        const p = ui.parsed;
        return { ...base, ok: base.ok || ui.res.status < 400, title: p.title || jsonTitle || domainOf(res.url), description: p.description, siteName: p.siteName, favicon: p.favicon, icons: p.icons, manifest: p.manifest };
      }
      return { ...base, title: jsonTitle || domainOf(res.url), favicon: `${origin}/favicon.ico` };
    }
    const parsed = parseHtml(res.text, res.url);
    // anti-bot / captcha / error interstitials (Cloudflare, bilibili, WAFs …) — keep only the favicon
    // so the bookmark falls back to the domain instead of being named "验证码" or "Just a moment..."
    if (BLOCKED_TITLE.test(parsed.title.trim()) || /\/(captcha|challenge|verify)(\/|\?|$)/i.test(new URL(res.url).pathname)) {
      return { url, title: "", description: "", image: "", favicon: parsed.favicon, siteName: "", type: "", text: "", ok: false, error: `blocked: ${parsed.title.slice(0, 60)}` };
    }
    return { url: res.url, ...parsed, ok: res.status < 400 };
  } catch (e) {
    const u = new URL(url);
    return {
      url,
      title: "",
      description: "",
      image: "",
      favicon: `${u.origin}/favicon.ico`,
      siteName: "",
      type: "",
      text: "",
      ok: false,
      error: fetchErrorReason(e),
    };
  }
}
