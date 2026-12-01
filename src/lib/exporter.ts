import "server-only";
import { prisma } from "./db";
import { buildNetscape, type ExportFolder } from "./netscape";

/** every site and content as a Netscape bookmark file: 「站点导航」/「收藏内容」 → one folder per category (list order) */
export async function exportBookmarks() {
  const [cats, sites, contents] = await Promise.all([
    prisma.category.findMany({ orderBy: [{ sort: "asc" }, { createdAt: "asc" }] }),
    prisma.site.findMany({ orderBy: [{ pinned: "desc" }, { sort: "asc" }, { createdAt: "asc" }], select: { url: true, name: true, categoryId: true, createdAt: true } }),
    prisma.content.findMany({ orderBy: [{ pinned: "desc" }, { sort: "asc" }, { createdAt: "desc" }], select: { url: true, title: true, categoryId: true, createdAt: true } }),
  ]);
  const group = (kind: "site" | "content", rows: { url: string; title: string; categoryId: string | null; createdAt: Date }[]) => {
    const folders: ExportFolder[] = cats.filter((c) => c.kind === kind).map((c) => ({ name: c.name, items: [] }));
    const byId = new Map(cats.filter((c) => c.kind === kind).map((c, i) => [c.id, folders[i]]));
    const loose: ExportFolder["items"] = [];
    for (const r of rows) (r.categoryId && byId.get(r.categoryId) ? byId.get(r.categoryId)!.items : loose).push({ url: r.url, title: r.title, addDate: r.createdAt.getTime() });
    return { folders: folders.filter((f) => f.items.length), loose };
  };
  return buildNetscape([
    { name: "站点导航", ...group("site", sites.map((s) => ({ ...s, title: s.name }))) },
    { name: "收藏内容", ...group("content", contents) },
  ]);
}
