import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { prisma } from "./db";
import { bgWrite } from "./bgwrite";
import { dataSubdir } from "./paths";
import { adminFetch as safeFetch } from "./ssrf";
import { sniff, type ImgInfo } from "./icons";

/*
 * Content cover cache (v0.5.0). The og:image of a saved page is downloaded once (SSRF-guarded, ≤ 3 MB, must be
 * an image by content-type AND by its bytes; SVG is not accepted for covers) into <data>/covers and served from
 * /api/cover/<file> as immutable. Files are named by the hash of the source URL, so contents sharing a cover share
 * the file. When the download fails the card keeps hot-linking the original URL. Backups include the files.
 */

export const coversDir = () => dataSubdir("covers");
const MAX = 3 * 1024 * 1024;
const OK_EXT: ImgInfo["ext"][] = ["png", "jpg", "gif", "webp"];
export const COVER_RE = /^c_[a-f0-9]{20}\.(png|jpg|gif|webp|avif)$/;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36";
export const COVER_MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif" };

export const coverUrl = (file: string) => (file ? `/api/cover/${file}` : "");
const base = (url: string) => `c_${createHash("sha1").update(url).digest("hex").slice(0, 20)}`;

const isAvif = (b: Buffer) => b.length > 12 && b.toString("ascii", 4, 8) === "ftyp" && /^avi[fs]$/.test(b.toString("ascii", 8, 12));

/** download one cover; returns the file name or "" */
export async function fetchCover(url: string): Promise<string> {
  if (!/^https?:\/\//i.test(url)) return "";
  const dir = coversDir();
  const b = base(url);
  for (const ext of [...OK_EXT, "avif"]) {
    if (await stat(path.join(/*turbopackIgnore: true*/ dir, `${b}.${ext}`)).then(() => true, () => false)) return `${b}.${ext}`;
  }
  try {
    const r = await safeFetch(url, { timeoutMs: 10000, maxBytes: MAX + 1, headers: { accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8", "user-agent": UA, referer: new URL(url).origin + "/" } });
    if (r.status >= 400 || r.buf.length > MAX || r.buf.length < 64) return "";
    const ct = (r.headers.get("content-type") ?? "").toLowerCase();
    if (ct && !ct.startsWith("image/") && !ct.startsWith("application/octet-stream") && !ct.startsWith("binary/")) return "";
    const info = sniff(r.buf);
    const ext = isAvif(r.buf) ? "avif" : info && OK_EXT.includes(info.ext) ? info.ext : null;
    if (!ext) return "";
    const name = `${b}.${ext}`;
    const tmp = path.join(/*turbopackIgnore: true*/ dir, `.${name}.${randomBytes(4).toString("hex")}`);
    await writeFile(tmp, r.buf);
    await rename(tmp, path.join(/*turbopackIgnore: true*/ dir, name));
    return name;
  } catch {
    return "";
  }
}

/** cache the cover of one content (fire and forget after an add / edit). Does not touch updatedAt. */
export async function cacheCover(id: string) {
  const c = await prisma.content.findUnique({ where: { id }, select: { cover: true } });
  if (!c) return "";
  const file = c.cover ? await fetchCover(c.cover) : "";
  await prisma.$executeRawUnsafe(`UPDATE Content SET coverFile = ?, coverCheckedAt = ? WHERE id = ? AND cover = ?`, file, Date.now(), id, c.cover);
  return file;
}

const g = globalThis as unknown as { __noctaCoverJob?: Promise<void> | null };

/** background: every content with a cover that was never cached (or failed > 3 days ago); then remove orphans */
export function backfillCovers() {
  if (g.__noctaCoverJob) return g.__noctaCoverJob;
  g.__noctaCoverJob = (async () => {
    let total = 0, ok = 0;
    for (let round = 0; round < 500; round++) {
      const stale = Date.now() - 3 * 86_400_000;
      const rows = await prisma.$queryRawUnsafe<{ id: string; cover: string }[]>(
        `SELECT id, cover FROM Content WHERE cover <> '' AND coverFile = '' AND (coverCheckedAt IS NULL OR coverCheckedAt < ?) LIMIT 120`,
        stale,
      );
      if (!rows.length) break;
      const byUrl = new Map<string, string[]>();
      for (const r of rows) byUrl.set(r.cover, [...(byUrl.get(r.cover) ?? []), r.id]);
      const jobs = [...byUrl.entries()];
      const worker = async () => {
        for (let j = jobs.shift(); j; j = jobs.shift()) {
          const file = await fetchCover(j[0]);
          if (file) ok += j[1].length;
          const ph = j[1].map(() => "?").join(",");
          await bgWrite(() => prisma.$executeRawUnsafe(`UPDATE Content SET coverFile = ?, coverCheckedAt = ? WHERE id IN (${ph})`, file, Date.now(), ...j[1]));
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      total += rows.length;
      if (rows.length < 120) break;
    }
    if (total) console.log(`[nocta] cover cache: ${ok}/${total} cached locally`);
    await pruneCovers();
  })()
    .catch((e) => console.error("[nocta] cover backfill failed", e))
    .finally(() => {
      g.__noctaCoverJob = null;
    });
  return g.__noctaCoverJob;
}

/** delete cover files no content points at any more */
export async function pruneCovers() {
  const used = new Set((await prisma.$queryRawUnsafe<{ f: string }[]>(`SELECT DISTINCT coverFile AS f FROM Content WHERE coverFile <> ''`)).map((r) => r.f));
  for (const f of await readdir(coversDir()).catch(() => [] as string[])) if (COVER_RE.test(f) && !used.has(f)) await unlink(path.join(/*turbopackIgnore: true*/ coversDir(), f)).catch(() => {});
}
