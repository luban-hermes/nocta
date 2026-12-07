/**
 * 站点 vs 收藏 classifier (v0.6.0, item 26). Pure functions — no I/O, so they are unit-testable.
 *   1) classifyByUrl   — URL shape rules, with a confidence
 *   2) classifyByMeta  — og:type / article:published_time / JSON-LD
 *   3) callers fall back to the AI (bookmarks.autoKind) and finally to the rules' lean / 站点
 */
export type Kind = "site" | "content";
export interface Verdict { kind: Kind; conf: number; why: string }
export interface MetaLike { title?: string; siteName?: string; type?: string; published?: string; ldTypes?: string[] }

/** at or above this a verdict is final without looking any further */
export const SURE = 0.85;
/** at or above this a verdict is good enough when the page itself says nothing */
export const OK = 0.7;

const LOCALE = /^([a-z]{2}([-_][a-z]{2,4})?|zh-hans|zh-hant)$/i;
const SITE_SEG = new Set(
  "app apps dashboard console login signin sign-in signup sign-up register home docs doc documentation download downloads pricing price product products features tools tool explore about chat studio playground editor workspace portal admin account store shop market marketplace search trending discover platform developer developers api welcome start get-started overview index main web en cn".split(" "),
);
const SITE_HOST = /^(app|apps|console|dashboard|docs|doc|admin|portal|my|cloud|studio|play|playground|chat|web|panel|manage|account|accounts|developer|developers|dev)\./i;
const CODE_HOST = /^(github\.com|gitlab\.com|gitee\.com|codeberg\.org|bitbucket\.org)$/;
const CONTENT_SEG = /^(blog|blogs|post|posts|p|article|articles|news|story|stories|status|statuses|video|videos|watch|shorts|question|questions|answer|answers|thread|threads|t|topic|topics|comments|discussion|discussions|issues|pull|wiki|entry|archives|archive|read|column|zhuanlan|note|notes|tutorial|tutorials|guide|guides|paper|papers|abs|pdf|reel|reels|clip|clips|episode|episodes|podcast|recipe|recipes|review|reviews|forum|showthread|viewtopic|item)$/i;

export function classifyByUrl(u: URL): Verdict {
  const host = u.hostname.toLowerCase().replace(/^(www|m|mobile)\./, "");
  const q = u.searchParams;
  if (host === "youtu.be" && u.pathname.length > 1) return { kind: "content", conf: 0.97, why: "youtu.be" };
  if (q.has("v") && /youtube\.com$/.test(host)) return { kind: "content", conf: 0.97, why: "watch?v" };
  let segs = u.pathname.split("/").filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch { return s; }
  });
  if (segs.length && /^(index|default|home)\.(html?|php|aspx?|jsp)$/i.test(segs[segs.length - 1])) segs = segs.slice(0, -1);
  if (segs.length && LOCALE.test(segs[0]) && !CODE_HOST.test(host)) segs = segs.slice(1);
  const idQuery = ["p", "id", "tid", "aid", "article", "post", "story", "itemid"].some((k) => q.has(k));
  if (!segs.length) {
    if (idQuery) return { kind: "content", conf: 0.8, why: "root + id query" };
    return { kind: "site", conf: 0.95, why: "root" };
  }
  const first = segs[0].toLowerCase();
  const last = segs[segs.length - 1];
  if (CODE_HOST.test(host)) {
    if (segs.length >= 2 && !SITE_SEG.has(first) && !/^(orgs|settings|marketplace|topics|collections|sponsors|features|login|explore|trending)$/.test(first))
      return { kind: "content", conf: 0.9, why: "code repo" };
    return { kind: "site", conf: 0.75, why: "code host page" };
  }
  if (/^(BV[0-9A-Za-z]{8,}|av\d+)$/.test(last)) return { kind: "content", conf: 0.95, why: "bilibili id" };
  if (/\/\d{4}\/\d{1,2}(\/|$)/.test("/" + segs.join("/") + "/")) return { kind: "content", conf: 0.92, why: "date path" };
  if (segs.length >= 2 && segs.some((s) => CONTENT_SEG.test(s))) return { kind: "content", conf: 0.9, why: "content segment" };
  if (segs.length === 1 && /^(watch|item|read|showthread\.php|viewtopic\.php)$/i.test(first) && [...q.keys()].length) return { kind: "content", conf: 0.9, why: "item query" };
  const looksId = (s: string) => /^\d{4,}$/.test(s) || (/^[0-9a-z_-]{8,}$/i.test(s) && /\d/.test(s) && /[a-z]/i.test(s) && !s.includes("-"));
  const longSlug = (s: string) => s.replace(/\.(html?|php|aspx?|md)$/i, "").split(/[-_]/).filter(Boolean).length >= 3 && s.length >= 16;
  if (segs.some(looksId)) return { kind: "content", conf: 0.82, why: "numeric/hash id" };
  if (longSlug(last)) return { kind: "content", conf: 0.85, why: "long slug" };
  if (/\.(html?|php|aspx?|pdf|md)$/i.test(last)) return { kind: "content", conf: 0.7, why: "document file" };
  if (SITE_SEG.has(first) && segs.length <= 2) return { kind: "site", conf: 0.88, why: "app path" };
  if (SITE_HOST.test(host) && segs.length <= 2) return { kind: "site", conf: 0.85, why: "app subdomain" };
  if (segs.length === 1 && first.length <= 24 && first.split("-").length <= 2 && !/\d{3,}/.test(first)) return { kind: "site", conf: 0.72, why: "short product path" };
  if (SITE_HOST.test(host)) return { kind: "site", conf: 0.6, why: "app subdomain (deep)" };
  return { kind: "content", conf: 0.55, why: "deep path" };
}

const norm = (s: string) => s.toLowerCase().replace(/[\s\-_|｜·:：,，.。!！()（）]/g, "");

export function classifyByMeta(m: MetaLike | null | undefined): Verdict | null {
  if (!m) return null;
  const type = (m.type || "").toLowerCase();
  const ld = (m.ldTypes ?? []).map((t) => t.toLowerCase());
  if (/^(article|video|music\.song|music\.album|book|blog|news)/.test(type)) return { kind: "content", conf: 0.92, why: `og:type ${type}` };
  if (ld.some((t) => /^(article|blogposting|newsarticle|techarticle|scholarlyarticle|report|videoobject|qapage|question|discussionforumposting|socialmediaposting|recipe|howto|review|podcastepisode|movie|episode|liveblogposting)$/.test(t)))
    return { kind: "content", conf: 0.9, why: "JSON-LD content" };
  if (m.published) return { kind: "content", conf: 0.85, why: "published_time" };
  const t = norm(m.title || "");
  const sn = norm(m.siteName || "");
  const brandy = !!t && !!sn && (t === sn || t.startsWith(sn) || sn.startsWith(t) || (t.includes(sn) && t.length <= sn.length + 30));
  if ((type === "website" || type === "product" || !type) && brandy) return { kind: "site", conf: 0.8, why: "website, title≈site name" };
  if (ld.some((t) => /^(website|organization|softwareapplication|webapplication|product|corporation|mobileapplication)$/.test(t)) && !ld.some((t) => /page$/.test(t) && t !== "webpage"))
    return { kind: "site", conf: 0.72, why: "JSON-LD site" };
  if (type === "profile") return { kind: "site", conf: 0.7, why: "og:type profile" };
  return null;
}

/** rules + page metadata (no AI). `null` = still ambiguous. */
export function combine(rule: Verdict, meta: Verdict | null): Verdict | null {
  if (rule.conf >= SURE) return rule;
  if (meta && (meta.kind === rule.kind || meta.conf >= rule.conf)) return meta.kind === rule.kind ? { ...rule, conf: Math.max(rule.conf, meta.conf), why: `${rule.why} + ${meta.why}` } : meta;
  if (rule.conf >= OK) return rule;
  return null;
}
