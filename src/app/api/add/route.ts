import { requireAdmin } from "@/lib/auth";
import { addByUrl, findByUrl } from "@/lib/bookmarks";
import { prisma } from "@/lib/db";
import { contentDTO, siteDTO } from "@/lib/data";
import { body, fail, json } from "@/lib/http";
import { addLink, cleanLinks, findSimilarSite, siteWithLinks } from "@/lib/sitelinks";

/**
 * add by URL: bare domain → 站点, URL with a path → 内容 (force with `as`).
 * `backups` (item 13) makes it a site with backup links; a site that looks like an existing one comes back with `similar`.
 */
export async function POST(req: Request) {
  const deny = await requireAdmin();
  if (deny) return deny;
  const b = await body<{ url?: string; as?: "site" | "content"; backups?: string[]; title?: string; categoryId?: string; dedupe?: boolean }>(req);
  const backups = (Array.isArray(b.backups) ? b.backups : []).filter((x) => typeof x === "string" && x.trim());
  try {
    // 书签小工具 (v0.5.0): saving a page that is already here answers with the existing item instead of a copy
    if (b.dedupe) {
      const hit = await findByUrl(b.url ?? "");
      if (hit?.kind === "site") {
        const s = await siteWithLinks(hit.id);
        if (s) return json({ kind: "site", site: siteDTO(s), existing: true, usedAi: false, fetched: true });
      } else if (hit) {
        const c = await prisma.content.findUnique({ where: { id: hit.id } });
        if (c) return json({ kind: "content", content: contentDTO(c), existing: true, usedAi: false, fetched: true });
      }
    }
    if (backups.length) cleanLinks([{ url: b.url ?? "" }, ...backups.map((url) => ({ url }))]);
    const r = await addByUrl(b.url ?? "", backups.length ? "site" : b.as === "site" || b.as === "content" ? b.as : undefined, { title: typeof b.title === "string" ? b.title : undefined, categoryId: typeof b.categoryId === "string" && b.categoryId ? b.categoryId : undefined });
    if (r.kind === "site") {
      for (const u of backups) await addLink(r.site.id, u).catch(() => null);
      const site = (await siteWithLinks(r.site.id)) ?? r.site;
      const similar = await findSimilarSite(r.site.id).catch(() => null);
      return json({ kind: "site", site: siteDTO(site), usedAi: r.usedAi, fetched: r.fetched, similar }, 201);
    }
    return json({ kind: "content", content: contentDTO(r.content), usedAi: r.usedAi, fetched: r.fetched }, 201);
  } catch (e) {
    return fail(e instanceof Error ? e.message : "添加失败");
  }
}
