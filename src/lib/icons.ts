import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Content, Site } from "@prisma/client";
import { prisma } from "./db";
import { bgWrite } from "./bgwrite";
import { fetchMeta, type IconCandidate, type PageMeta } from "./metadata";
import { dataSubdir } from "./paths";
import { adminFetch as safeFetch, fetchErrorReason } from "./ssrf";
import { INTERNAL_NAME, isPrivateAddr, parseIp } from "./netpolicy";
import { iconChanged } from "./iconver";

/*
 * Server-side favicon cache. Icons are fetched once (SSRF-guarded), validated by their magic bytes and
 * stored in <data>/icons; the UI loads them from /api/icon/<kind>/<id>, so no hot-linking, no referrer
 * blocks and no letter tiles unless every source failed.
 */

export const iconsDir = () => dataSubdir("icons");
const MAX_BYTES = 1024 * 1024;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36";

export type ImgInfo = { ext: "png" | "jpg" | "gif" | "webp" | "ico" | "svg"; w: number };

/** sniff an image by its bytes (content-type headers lie); returns null for HTML error pages etc. */
export function sniff(buf: Buffer): ImgInfo | null {
  if (buf.length < 24) return null;
  if (buf.readUInt32BE(0) === 0x89504e47) return { ext: "png", w: buf.readUInt32BE(16) };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let w = 64;
    for (let i = 2; i < buf.length - 9; ) {
      if (buf[i] !== 0xff) break;
      const m = buf[i + 1], len = buf.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        w = buf.readUInt16BE(i + 7);
        break;
      }
      i += 2 + len;
    }
    return { ext: "jpg", w };
  }
  if (buf.toString("ascii", 0, 4) === "GIF8") return { ext: "gif", w: buf.readUInt16LE(6) };
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    const t = buf.toString("ascii", 12, 16);
    const w = t === "VP8X" ? 1 + buf.readUIntLE(24, 3) : t === "VP8L" ? 1 + (buf.readUInt16LE(21) & 0x3fff) : buf.readUInt16LE(26) & 0x3fff;
    return { ext: "webp", w };
  }
  if (buf.readUInt16LE(0) === 0 && buf.readUInt16LE(2) === 1) {
    const n = buf.readUInt16LE(4);
    if (n < 1 || n > 64 || buf.length < 6 + n * 16) return null;
    let w = 0;
    for (let i = 0; i < n; i++) w = Math.max(w, buf[6 + i * 16] || 256);
    return { ext: "ico", w };
  }
  const head = buf.subarray(0, 1024).toString("utf8").trimStart().toLowerCase();
  if ((head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) && !head.includes("<html")) return { ext: "svg", w: 512 };
  return null;
}

export const MIME: Record<ImgInfo["ext"], string> = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp", ico: "image/x-icon", svg: "image/svg+xml" };

type Img = { buf: Buffer; info: ImgInfo };
type ImgResult = { img: Img; reason?: undefined } | { img: null; reason: string };

/* ---------- data: URIs (v0.6.3): decoded locally, never fetched ---------- */
const DATA_MIME = new Set(["image/svg+xml", "image/png", "image/x-icon", "image/vnd.microsoft.icon", "image/ico", "image/jpeg", "image/jpg", "image/pjpeg", "image/gif", "image/webp"]);

/** percent-decode to bytes; a stray "%" that is not followed by two hex digits is kept as is */
function pctBytes(s: string) {
  const out: number[] = [];
  const raw = Buffer.from(s, "utf8");
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === 0x25 && i + 2 < raw.length && /^[0-9a-f]{2}$/i.test(String.fromCharCode(raw[i + 1], raw[i + 2]))) {
      out.push(parseInt(String.fromCharCode(raw[i + 1], raw[i + 2]), 16));
      i += 2;
    } else out.push(c);
  }
  return Buffer.from(out);
}

/** decode `data:image/…[;base64],…` (image types only, ≤ 1 MB) and validate it like a downloaded icon */
export function decodeDataIcon(uri: string): ImgResult {
  const m = /^\s*data:([^,]*),([\s\S]*)$/i.exec(uri);
  if (!m) return { img: null, reason: "data: 地址格式无效" };
  if (m[2].length > MAX_BYTES * 3) return { img: null, reason: "图片超过 1 MB" };
  const params = m[1].split(";").map((x) => x.trim().toLowerCase());
  if (!DATA_MIME.has(params[0])) return { img: null, reason: `不支持的图片类型（${params[0] || "未声明"}）` };
  let buf: Buffer;
  if (params.includes("base64")) {
    const b64 = pctBytes(m[2]).toString("latin1").replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(b64)) return { img: null, reason: "data: 地址的 base64 无效" };
    buf = Buffer.from(b64, "base64");
  } else buf = pctBytes(m[2]);
  if (buf.length >= MAX_BYTES) return { img: null, reason: "图片超过 1 MB" };
  const info = sniff(buf);
  if (!info || info.w < 1) return { img: null, reason: "返回的不是图片" };
  return { img: { buf, info } };
}

/**
 * single-colour SVGs drawn with `currentColor` turn black inside <img> (invisible on the dark theme).
 * Only currentColor + no other colour → `mono` (the UI paints it with the theme text colour via a CSS mask);
 * currentColor mixed with real colours → currentColor becomes a neutral grey readable on both themes.
 */
export function monoSvg(buf: Buffer): { buf: Buffer; mono: boolean } {
  const s = buf.toString("utf8");
  if (!/currentcolor/i.test(s)) return { buf, mono: false };
  const NEUTRAL = new Set(["none", "currentcolor", "transparent", "inherit", "initial", "unset"]);
  let other = false;
  for (const c of s.matchAll(/(?:^|[\s;"'{])(?:fill|stroke|stop-color|flood-color|lighting-color|color)\s*[=:]\s*["']?\s*([^"';}>\s]+)/gi))
    if (!NEUTRAL.has(c[1].toLowerCase())) other = true;
  if (!other) return { buf, mono: true };
  return { buf: Buffer.from(s.replace(/currentcolor/gi, "#8b95a7")), mono: false };
}

/** stored file extension: monochrome SVGs get `.m.svg` so the UI knows to tint them */
function storeAs(img: Img) {
  if (img.info.ext !== "svg") return { buf: img.buf, ext: img.info.ext as string };
  const { buf, mono } = monoSvg(img.buf);
  return { buf, ext: mono ? "m.svg" : "svg" };
}

async function fetchImageR(url: string, timeoutMs = 6000): Promise<ImgResult> {
  if (/^\s*data:/i.test(url)) return decodeDataIcon(url);
  try {
    const r = await safeFetch(url, { timeoutMs, maxBytes: MAX_BYTES, sameHostRetry: true, headers: { accept: "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5", "user-agent": UA } });
    if (r.status >= 400) return { img: null, reason: `HTTP ${r.status}` };
    if (r.buf.length >= MAX_BYTES) return { img: null, reason: "图片超过 1 MB" };
    const info = sniff(r.buf);
    if (!info || info.w < 1) return { img: null, reason: "返回的不是图片" };
    return { img: { buf: r.buf, info } };
  } catch (e) {
    return { img: null, reason: fetchErrorReason(e) };
  }
}

async function fetchImage(url: string, timeoutMs = 6000): Promise<Img | null> {
  return (await fetchImageR(url, timeoutMs)).img;
}

async function manifestIcons(url: string): Promise<IconCandidate[]> {
  try {
    const r = await safeFetch(url, { timeoutMs: 5000, maxBytes: 128 * 1024, sameHostRetry: true, headers: { accept: "application/manifest+json,application/json" } });
    if (r.status >= 400) return [];
    const j = JSON.parse(r.text) as { icons?: { src?: string; sizes?: string; type?: string; purpose?: string }[] };
    return (j.icons ?? [])
      .filter((i) => i.src && !/monochrome/.test(i.purpose ?? ""))
      .map((i) => {
        const size = Math.max(...(i.sizes ?? "").split(/\s+/).map((x) => Number(x.split(/x/i)[0]) || 0), 0);
        return { url: new URL(i.src!, r.url).toString(), score: /svg/.test(i.type ?? i.src ?? "") ? 400 : Math.min(size || 96, 256) };
      });
  } catch {
    return [];
  }
}

/**
 * the icon cache key: host name plus a non-default port (v0.6.4). Self-hosted apps often share one IP
 * (192.168.1.5:3000 Grafana, :8317 CLIProxyAPI, :5001 DSM …) — keyed by the name alone they overwrote each
 * other's file and the backfill fetched one of them for all. Default ports keep the old key (no re-fetch).
 */
export const iconKey = (u: string) => {
  try {
    return new URL(u).host.replace(/^www\./, "");
  } catch {
    return "";
  }
};
const hostOf = iconKey;

/** IP literal in a private range, or a LAN-only name — never sent to public icon services */
export async function isLanHost(host: string) {
  const h = host.replace(/^\[|\]$/g, "");
  if (parseIp(h)) return isPrivateAddr(h);
  if (INTERNAL_NAME.test(h) || !h.includes(".")) return true;
  const addrs = await lookup(h, { all: true }).catch(() => []);
  return addrs.some((a) => isPrivateAddr(a.address));
}

/** well-known paths tried when the page declares nothing usable (also for pages that fail to load) */
export const FALLBACK_PATHS: [string, number][] = [
  ["/apple-touch-icon.png", 179],
  ["/apple-touch-icon-precomposed.png", 178],
  ["/favicon.png", 33],
  ["/favicon.svg", 300],
  ["/favicon.ico", 32],
];

/**
 * find the clearest icon of a site: apple-touch-icon, manifest icons, <link rel=icon> (largest),
 * well-known paths, then public icon services (public hosts only). `reason` says why nothing was found.
 */
export async function discoverIconR(pageUrl: string, meta?: Partial<PageMeta>, extra: string[] = []): Promise<{ img: Img | null; reason: string }> {
  const u = new URL(pageUrl);
  // v0.6.4: without metadata (「重新抓取图标」, backfill) read the bookmark's own page — a site saved as
  // /management.html or /grafana/ declares its icons there — and the home page when that declares none
  let page: Partial<PageMeta> | null | undefined = meta?.icons ? meta : null;
  if (!page) {
    const own = await fetchMeta(pageUrl).catch(() => null);
    const home = own?.icons?.length || u.pathname === "/" ? null : await fetchMeta(u.origin + "/").catch(() => null);
    page = home?.icons?.length ? { ...home, icons: [...(own?.icons ?? []), ...home.icons], manifest: own?.manifest || home.manifest } : own;
  }
  const cands: IconCandidate[] = [...(page?.icons ?? [])];
  if (page?.manifest) cands.push(...(await manifestIcons(page.manifest)));
  // the page may have redirected to another origin (DSM :5000 → https :5001); try both
  const origins = new Set([u.origin]);
  try {
    if (page?.url) origins.add(new URL(page.url).origin);
  } catch {}
  for (const o of origins) for (const [p, score] of FALLBACK_PATHS) cands.push({ url: o + p, score });
  for (const e of extra) if (e) cands.push({ url: e, score: 150 });
  const seen = new Set<string>();
  const list = cands.sort((a, b) => b.score - a.score).filter((c) => !seen.has(c.url) && seen.add(c.url)).slice(0, 10);

  const res = await Promise.all(list.map((c) => fetchImageR(c.url)));
  const got = res.map((r) => r.img).filter(Boolean) as Img[];
  // prefer vector, then the widest raster (≥ 32px counts as "clear enough")
  let best = got.sort((a, b) => b.info.w - a.info.w)[0] ?? null;
  const lan = await isLanHost(u.hostname);
  if ((!best || best.info.w < 32) && !lan) {
    const host = u.hostname;
    for (const svc of [`https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`, `https://icons.duckduckgo.com/ip3/${encodeURIComponent(host)}.ico`]) {
      const r = await fetchImage(svc);
      if (r && r.info.w > (best?.info.w ?? 0)) best = r;
      if (best && best.info.w >= 32) break;
    }
  }
  if (best) return { img: best, reason: "" };
  // the most telling reason: the page itself, else the first network error, else the first answer
  const pageErr = page && page.ok === false && page.error && !/^blocked/.test(page.error) ? page.error : "";
  const reasons = res.map((r) => r.reason).filter(Boolean) as string[];
  const net = reasons.find((r) => !/^HTTP |不是图片|超过/.test(r));
  return { img: null, reason: pageErr || net || reasons[0] || "页面没有声明图标" };
}

export async function discoverIcon(pageUrl: string, meta?: Partial<PageMeta>, extra: string[] = []) {
  return (await discoverIconR(pageUrl, meta, extra)).img;
}

async function writeIcon(name: string, buf: Buffer) {
  const dir = iconsDir();
  const tmp = path.join(/*turbopackIgnore: true*/ dir, `.${name}.${randomBytes(4).toString("hex")}`);
  await writeFile(tmp, buf);
  await rename(tmp, path.join(/*turbopackIgnore: true*/ dir, name));
  iconChanged(name);
  return name;
}

/** files fetched for a host are shared by every bookmark on that host */
export const hostFile = (host: string, ext: string) => `h_${createHash("sha1").update(host).digest("hex").slice(0, 16)}.${ext}`;

export async function saveHostIconR(pageUrl: string, meta?: Partial<PageMeta>, extra: string[] = []): Promise<{ file: string; reason: string }> {
  const host = hostOf(pageUrl);
  if (!host) return { file: "", reason: "地址无效" };
  const { img, reason } = await discoverIconR(pageUrl, meta, extra);
  if (!img) return { file: "", reason };
  const st = storeAs(img);
  return { file: await writeIcon(hostFile(host, st.ext), st.buf), reason: "" };
}

export async function saveHostIcon(pageUrl: string, meta?: Partial<PageMeta>, extra: string[] = []) {
  return (await saveHostIconR(pageUrl, meta, extra)).file;
}

export async function saveCustomIcon(id: string, buf: Buffer) {
  const info = sniff(buf);
  if (!info) throw new Error("不是有效的图片（支持 PNG / JPG / GIF / WebP / ICO / SVG）");
  const st = storeAs({ buf, info });
  return writeIcon(`u_${id}_${randomBytes(4).toString("hex")}.${st.ext}`, st.buf);
}

export async function fetchCustomIcon(id: string, url: string) {
  const { img, reason } = await fetchImageR(url, 8000);
  if (!img) throw new Error(`无法从该地址获取图片：${reason}`);
  const st = storeAs(img);
  return writeIcon(`u_${id}_${randomBytes(4).toString("hex")}.${st.ext}`, st.buf);
}

export async function removeIconFile(name: string) {
  if (!name.startsWith("u_")) return; // host files are shared
  await unlink(path.join(/*turbopackIgnore: true*/ iconsDir(), path.basename(name))).catch(() => {});
  iconChanged(name);
}

export async function readIcon(name: string) {
  const safe = path.basename(name);
  if (!safe || safe !== name) return null;
  const buf = await readFile(path.join(/*turbopackIgnore: true*/ iconsDir(), safe)).catch(() => null);
  if (!buf) return null;
  const ext = safe.split(".").pop() as ImgInfo["ext"];
  return { buf, type: MIME[ext] ?? "application/octet-stream" };
}

/* ---------------- record helpers ---------------- */

export type IconKind = "site" | "content";

/** fetch (or re-fetch) the icon for one bookmark; other bookmarks on the same host share the file */
export async function refreshIcon(kind: "site", id: string, meta?: Partial<PageMeta>): Promise<Site | null>;
export async function refreshIcon(kind: "content", id: string, meta?: Partial<PageMeta>): Promise<Content | null>;
export async function refreshIcon(kind: IconKind, id: string, meta?: Partial<PageMeta>): Promise<Site | Content | null>;
export async function refreshIcon(kind: IconKind, id: string, meta?: Partial<PageMeta>): Promise<Site | Content | null> {
  return (await refreshIconR(kind, id, meta)).rec;
}

/** like refreshIcon, plus a short reason when no icon was found (shown in the 「重新抓取图标」 toast) */
export async function refreshIconR(kind: IconKind, id: string, meta?: Partial<PageMeta>, opts: { keepOnFail?: boolean } = {}): Promise<{ rec: Site | Content | null; reason: string }> {
  const rec = kind === "site" ? await prisma.site.findUnique({ where: { id } }) : await prisma.content.findUnique({ where: { id } });
  if (!rec) return { rec: null, reason: "书签不存在" };
  const { file, reason } = await saveHostIconR(rec.url, meta, rec.favicon ? [rec.favicon] : []).catch((e) => ({ file: "", reason: fetchErrorReason(e) }));
  // v0.6.4: a failed 「重新抓取图标」 keeps the icon the bookmark already had (it used to be wiped); custom
  // icons are still discarded, as asked
  const keep = opts.keepOnFail && !file && !rec.iconCustom && rec.iconFile && (await readIcon(rec.iconFile)) ? rec.iconFile : "";
  const data = { iconFile: file || keep, iconCustom: false, iconCheckedAt: new Date() };
  if (rec.iconCustom && rec.iconFile) await removeIconFile(rec.iconFile);
  const out = kind === "site" ? await prisma.site.update({ where: { id }, data }) : await prisma.content.update({ where: { id }, data });
  return { rec: out, reason: file ? "" : reason || "未找到图标" };
}

/** forget earlier failures of bookmarks without an icon and run the backfill again (network settings changed) */
export async function retryMissingIcons() {
  const where = { iconFile: "", iconCustom: false };
  await bgWrite(() => prisma.site.updateMany({ where, data: { iconCheckedAt: null } }));
  await bgWrite(() => prisma.content.updateMany({ where, data: { iconCheckedAt: null } }));
  return backfillIcons();
}

const g = globalThis as unknown as { __noctaIconJob?: Promise<void> | null };

/**
 * v0.6.4 one-off: up to v0.6.3 every port of one host shared a single icon file (and the backfill fetched one
 * of them for all). Bookmarks on a non-default port whose file still has the old name are fetched again under
 * their own key; when that fails they keep what they had. Runs before the normal backfill; cheap when done.
 */
export async function rekeyPortIcons() {
  const pick = { id: true, url: true, favicon: true, iconFile: true };
  const where = { iconCustom: false, iconFile: { startsWith: "h_" }, url: { contains: ":" } };
  const [sites, contents] = await Promise.all([prisma.site.findMany({ where, select: pick }), prisma.content.findMany({ where, select: pick })]);
  const groups = new Map<string, { url: string; favicons: Set<string>; sites: string[]; contents: string[] }>();
  for (const [kind, list] of [["site", sites], ["content", contents]] as const)
    for (const r of list) {
      let u: URL;
      try {
        u = new URL(r.url);
      } catch {
        continue;
      }
      if (!u.port) continue; // default port: key unchanged
      const key = iconKey(r.url);
      if (r.iconFile.replace(/\.(m\.svg|[a-z]+)$/, "") === hostFile(key, "x").replace(/\.x$/, "")) continue; // already rekeyed
      const e = groups.get(key) ?? { url: r.url, favicons: new Set<string>(), sites: [], contents: [] };
      if (r.favicon) e.favicons.add(r.favicon);
      (kind === "site" ? e.sites : e.contents).push(r.id);
      groups.set(key, e);
    }
  const jobs = [...groups.values()];
  const worker = async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) {
      const file = await saveHostIcon(j.url, undefined, [...j.favicons]).catch(() => "");
      if (!file) continue;
      const data = { iconFile: file, iconCheckedAt: new Date() };
      if (j.sites.length) await bgWrite(() => prisma.site.updateMany({ where: { id: { in: j.sites }, iconCustom: false }, data }));
      if (j.contents.length) await bgWrite(() => prisma.content.updateMany({ where: { id: { in: j.contents }, iconCustom: false }, data }));
    }
  };
  if (jobs.length) {
    await Promise.all([worker(), worker(), worker()]);
    console.log(`[nocta] icons: ${groups.size} host:port group(s) re-keyed`);
  }
}

/** background backfill: bookmarks without a cached icon (never tried, or last try > 3 days ago) */
export function backfillIcons() {
  if (g.__noctaIconJob) return g.__noctaIconJob;
  g.__noctaIconJob = (async () => {
    // v0.5.0: keep going in rounds of 400 until nothing is left (an import can add thousands at once)
    for (let round = 0; round < 200; round++) if (!(await backfillRound())) break;
  })()
    .catch((e) => console.error("[nocta] icon backfill failed", e))
    .finally(() => {
      g.__noctaIconJob = null;
    });
  return g.__noctaIconJob;
}

async function backfillRound() {
  {
    const stale = new Date(Date.now() - 3 * 86_400_000);
    const where = { iconFile: "", iconCustom: false, OR: [{ iconCheckedAt: null }, { iconCheckedAt: { lt: stale } }] };
    const [sites, contents] = await Promise.all([
      prisma.site.findMany({ where, select: { id: true, url: true, favicon: true }, take: 400 }),
      prisma.content.findMany({ where, select: { id: true, url: true, favicon: true }, take: 400 }),
    ]);
    const byHost = new Map<string, { url: string; favicons: Set<string>; sites: string[]; contents: string[] }>();
    for (const [kind, list] of [["site", sites], ["content", contents]] as const)
      for (const r of list) {
        const h = hostOf(r.url);
        if (!h) continue;
        const e = byHost.get(h) ?? { url: r.url, favicons: new Set<string>(), sites: [], contents: [] };
        if (r.favicon) e.favicons.add(r.favicon);
        (kind === "site" ? e.sites : e.contents).push(r.id);
        if (kind === "site") e.url = r.url;
        byHost.set(h, e);
      }
    const jobs = [...byHost.values()];
    let done = 0;
    const worker = async () => {
      for (let j = jobs.shift(); j; j = jobs.shift()) {
        const file = await saveHostIcon(j.url, undefined, [...j.favicons]).catch(() => "");
        const data = { iconFile: file, iconCheckedAt: new Date() };
        if (j.sites.length) await bgWrite(() => prisma.site.updateMany({ where: { id: { in: j.sites }, iconCustom: false }, data }));
        if (j.contents.length) await bgWrite(() => prisma.content.updateMany({ where: { id: { in: j.contents }, iconCustom: false }, data }));
        done++;
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (done) console.log(`[nocta] icon backfill: ${done} host(s) processed`);
    return sites.length === 400 || contents.length === 400;
  }
}
