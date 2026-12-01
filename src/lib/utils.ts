import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function normalizeUrl(input: string): URL | null {
  let s = input.trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = "https://" + s;
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname.includes(".") && u.hostname !== "localhost" && !/^\[/.test(u.hostname)) return null;
    return u;
  } catch {
    return null;
  }
}

export function domainOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** a bare domain (no meaningful path / query) is treated as a site; anything deeper is content */
export function isBareDomain(u: URL) {
  return (u.pathname === "/" || u.pathname === "") && !u.search && !u.hash;
}

export function splitTags(s: string): string[] {
  return s
    .split(/[,，]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

export function joinTags(tags: unknown): string {
  const arr = Array.isArray(tags) ? tags : typeof tags === "string" ? splitTags(tags) : [];
  return [...new Set(arr.map((t) => String(t).trim().replace(/^#/, "")).filter(Boolean))].slice(0, 6).join(",");
}

export function clip(s: string, n: number) {
  s = s.replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

/* ---------------- short name from a domain (v0.5.0, item 13) ---------------- */

const BRANDS: Record<string, string> = {
  github: "GitHub", gitlab: "GitLab", youtube: "YouTube", openai: "OpenAI", chatgpt: "ChatGPT", linkedin: "LinkedIn", stackoverflow: "Stack Overflow",
  bilibili: "Bilibili", zhihu: "知乎", weibo: "微博", douban: "豆瓣", baidu: "百度", taobao: "淘宝", jd: "京东", qq: "QQ", csdn: "CSDN", v2ex: "V2EX",
  npmjs: "npm", pypi: "PyPI", mdn: "MDN", deepseek: "DeepSeek", huggingface: "Hugging Face", cloudflare: "Cloudflare", vercel: "Vercel", figma: "Figma",
  icloud: "iCloud", paypal: "PayPal", tiktok: "TikTok", wechat: "WeChat", whatsapp: "WhatsApp", reddit: "Reddit", x: "X", producthunt: "Product Hunt",
  ycombinator: "Y Combinator", wikipedia: "Wikipedia", gitee: "Gitee", juejin: "掘金", sspai: "少数派", aliyun: "阿里云", feishu: "飞书", notion: "Notion",
};
const MULTI_TLD = /\.(com|net|org|gov|edu|co|ac)\.[a-z]{2}$|\.(co|or|ne|go)\.(jp|kr)$/i;
const SUB_SKIP = /^(www\d*|m|mobile|wap|web|app|home|en|cn|zh|us|i)$/i;
const cap = (s: string) => (BRANDS[s.toLowerCase()] ?? (/^[a-z0-9-]+$/i.test(s) ? s.charAt(0).toUpperCase() + s.slice(1) : s));

/**
 * "github.com" → "GitHub", "docs.python.org" → "Python Docs", "news.ycombinator.com" → "Y Combinator News",
 * "192.168.1.2:8080" → "192.168.1.2:8080". Used instead of the raw URL when a page's title cannot be read.
 */
export function nameFromUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url.slice(0, 40);
  }
  const host = u.hostname.toLowerCase();
  if (/^[\d.]+$/.test(host) || host.includes(":") || !host.includes(".")) return u.host;
  const labels = host.split(".");
  const tldParts = MULTI_TLD.test(host) ? 2 : 1;
  const core = labels.slice(0, labels.length - tldParts);
  if (!core.length) return host;
  const brand = cap(core[core.length - 1]);
  const sub = core.slice(0, -1).filter((x) => !SUB_SKIP.test(x));
  const s = sub.length ? sub[sub.length - 1] : "";
  return s && s.length <= 12 ? `${brand} ${cap(s)}` : brand;
}
