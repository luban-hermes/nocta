/*
 * Netscape bookmark file (the "bookmarks.html" every browser exports and imports: Chrome, Edge, Firefox, Safari).
 * v0.5.0: parse for 导入, generate for 导出. Pure functions, no I/O.
 */

export interface ParsedBookmark {
  url: string;
  title: string;
  /** folder names from the outermost to the innermost (browser root containers already removed) */
  path: string[];
  addDate?: number;
  /** "site" | "content" when the file says so (our own export: 「站点导航」/「收藏内容」 top folders) */
  kindHint?: "site" | "content";
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
export function decodeHtml(s: string) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeCp(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeCp(Number(d)))
    .replace(/&([a-z#0-9]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}
const safeCp = (n: number) => {
  try {
    return String.fromCodePoint(n);
  } catch {
    return "";
  }
};
export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** the browsers' own top-level containers — not real categories */
const ROOTS = /^(bookmarks?( bar| toolbar| menu)?|bookmarks? (bar|toolbar|menu)|favorites( bar)?|other bookmarks|mobile bookmarks|书签栏|书签工具栏|书签菜单|其他书签|移动设备书签|收藏夹栏|收藏夹|其他收藏夹|个人收藏|favoris|lesezeichen(symbolleiste)?|reading list|阅读列表)$/i;
export const OUR_ROOTS: Record<string, "site" | "content"> = { 站点导航: "site", 收藏内容: "content" };

function attr(tag: string, name: string) {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? decodeHtml(m[2] ?? m[3] ?? m[4] ?? "") : "";
}

/**
 * Tolerant streaming-style scan: <H3> opens a folder (its <DL> follows), </DL> closes the innermost one,
 * <A HREF> is a bookmark. Works with the slightly different dialects of Chrome / Edge / Firefox / Safari
 * (unclosed <DT>/<p>, upper or lower case, PERSONAL_TOOLBAR_FOLDER attributes …).
 */
export function parseNetscape(html: string): { items: ParsedBookmark[]; folders: number; isBookmarkFile: boolean } {
  const isBookmarkFile = /<!DOCTYPE\s+NETSCAPE-Bookmark-file/i.test(html.slice(0, 2000)) || /<DL>/i.test(html.slice(0, 20000));
  const items: ParsedBookmark[] = [];
  const stack: { name: string; open: boolean }[] = []; // folder names; open = its <DL> started
  let pending: string | null = null; // an <H3> seen, waiting for its <DL>
  let folders = 0;
  const re = /<h3\b([^>]*)>([\s\S]*?)<\/h3>|<a\b([^>]*)>([\s\S]*?)<\/a>|<dl\b[^>]*>|<\/dl>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const tok = m[0];
    if (m[2] !== undefined) {
      pending = decodeHtml(m[2].replace(/<[^>]+>/g, "")).trim() || "未命名";
      folders++;
    } else if (/^<dl/i.test(tok)) {
      stack.push({ name: pending ?? "", open: true });
      pending = null;
    } else if (/^<\/dl/i.test(tok)) {
      stack.pop();
    } else if (m[3] !== undefined) {
      const href = attr(`<a ${m[3]}>`, "href").trim();
      if (!/^https?:\/\//i.test(href)) continue; // javascript:, place:, file:, chrome:// …
      const names = stack.map((s) => s.name).filter(Boolean);
      let kindHint: ParsedBookmark["kindHint"];
      while (names.length && ROOTS.test(names[0])) names.shift();
      if (names.length && OUR_ROOTS[names[0]]) kindHint = OUR_ROOTS[names.shift()!];
      const add = Number(attr(`<a ${m[3]}>`, "add_date"));
      items.push({
        url: href,
        title: decodeHtml(m[4].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim(),
        path: names,
        ...(add > 0 ? { addDate: add < 1e11 ? add * 1000 : Math.round(add / 1000) } : {}),
        ...(kindHint ? { kindHint } : {}),
      });
    }
  }
  return { items, folders, isBookmarkFile };
}

/**
 * Category name for a folder path. The app's categories are flat (one level, ≤ 20 chars), so a nested folder
 * becomes 「父/子」 (only the last two levels); a top-level folder keeps its name; bookmarks outside any folder
 * stay 未分类.
 */
export function categoryFor(path: string[]): string | null {
  const p = path.map((x) => x.replace(/\//g, "∕").trim()).filter(Boolean);
  if (!p.length) return null;
  const name = p.length === 1 ? p[0] : `${p[p.length - 2]}/${p[p.length - 1]}`;
  return name.length > 20 ? name.slice(0, 19) + "…" : name;
}

/**
 * normalised form used for duplicate detection: scheme + host lower-cased, no "www.", default port, fragment,
 * trailing slash and utm_* / tracking parameters removed, remaining parameters sorted.
 */
export function urlKey(raw: string): string {
  try {
    const u = new URL(raw.trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const port = u.port && !((u.protocol === "http:" && u.port === "80") || (u.protocol === "https:" && u.port === "443")) ? `:${u.port}` : "";
    const params = [...u.searchParams.entries()].filter(([k]) => !/^(utm_\w+|spm|from|ref|ref_src|fbclid|gclid|share_source|share_medium|vd_source)$/i.test(k)).sort(([a], [b]) => a.localeCompare(b));
    const q = params.length ? "?" + params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&") : "";
    const path = u.pathname.replace(/\/+$/, "");
    return `${host}${port}${path}${q}`;
  } catch {
    return raw.trim().toLowerCase();
  }
}

export interface ExportFolder {
  name: string;
  items: { url: string; title: string; addDate?: number }[];
}

/** standard Netscape bookmark file: top folders 「站点导航」 and 「收藏内容」, one sub-folder per category */
export function buildNetscape(groups: { name: string; folders: ExportFolder[]; loose: ExportFolder["items"] }[], now = Date.now()): string {
  const ts = (n?: number) => Math.floor((n ?? now) / 1000);
  const out: string[] = [
    "<!DOCTYPE NETSCAPE-Bookmark-file-1>",
    "<!-- This is an automatically generated file.",
    "     It will be read and overwritten.",
    "     DO NOT EDIT! -->",
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    "<TITLE>Bookmarks</TITLE>",
    "<H1>Bookmarks</H1>",
    "<DL><p>",
  ];
  const link = (ind: string, i: ExportFolder["items"][number]) => out.push(`${ind}<DT><A HREF="${escapeHtml(i.url)}" ADD_DATE="${ts(i.addDate)}">${escapeHtml(i.title || i.url)}</A>`);
  for (const g of groups) {
    out.push(`    <DT><H3 ADD_DATE="${ts()}" LAST_MODIFIED="${ts()}">${escapeHtml(g.name)}</H3>`, "    <DL><p>");
    for (const f of g.folders) {
      out.push(`        <DT><H3 ADD_DATE="${ts()}" LAST_MODIFIED="${ts()}">${escapeHtml(f.name)}</H3>`, "        <DL><p>");
      for (const i of f.items) link("            ", i);
      out.push("        </DL><p>");
    }
    for (const i of g.loose) link("        ", i);
    out.push("    </DL><p>");
  }
  out.push("</DL><p>", "");
  return out.join("\n");
}
