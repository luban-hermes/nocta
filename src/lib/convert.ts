import "server-only";
import { prisma } from "./db";
import { contentDTO, siteDTO } from "./data";
import { guessContentType } from "./bookmarks";
import { clip, domainOf } from "./utils";

/** same-name category of the other kind, else the first one (else none) */
async function targetCategory(from: string | null, kind: "site" | "content") {
  const name = from ? (await prisma.category.findUnique({ where: { id: from } }))?.name : undefined;
  const cats = await prisma.category.findMany({ where: { kind }, orderBy: { sort: "asc" } });
  return (name ? cats.find((c) => c.name === name) : undefined) ?? cats[0] ?? null;
}

/** 转为收藏 / 转为站点 (v0.6.0, item 26): moves one row between Site and Content, keeping name/title, url, icon, category, pinned */
export async function convertItem(kind: "site" | "content", id: string) {
  if (kind === "site") {
    const s = await prisma.site.findUnique({ where: { id } });
    if (!s) throw new Error("站点不存在");
    const cat = await targetCategory(s.categoryId, "content");
    const min = await prisma.content.aggregate({ _min: { sort: true } });
    const u = new URL(s.url);
    const [c] = await prisma.$transaction([
      prisma.content.create({
        data: { url: s.url, title: s.name, summary: clip(s.description, 300), favicon: s.favicon, iconFile: s.iconFile, iconCustom: s.iconCustom, iconCheckedAt: s.iconCheckedAt, pinned: s.pinned, sort: (min._min.sort ?? 1024) - 1024, domain: domainOf(s.url), type: guessContentType(u), categoryId: cat?.id ?? null },
      }),
      prisma.site.delete({ where: { id } }),
    ]);
    return { kind: "content" as const, from: id, content: contentDTO(c) };
  }
  const c = await prisma.content.findUnique({ where: { id } });
  if (!c) throw new Error("收藏不存在");
  const cat = await targetCategory(c.categoryId, "site");
  const max = await prisma.site.aggregate({ _max: { sort: true } });
  const [s] = await prisma.$transaction([
    prisma.site.create({
      data: { url: c.url, name: clip(c.title, 40) || domainOf(c.url), description: clip(c.summary, 200), favicon: c.favicon, iconFile: c.iconFile, iconCustom: c.iconCustom, iconCheckedAt: c.iconCheckedAt, pinned: c.pinned, sort: (max._max.sort ?? 0) + 1024, categoryId: cat?.id ?? null },
      include: { links: true },
    }),
    prisma.content.delete({ where: { id } }),
  ]);
  return { kind: "site" as const, from: id, site: siteDTO(s) };
}
