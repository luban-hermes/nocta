import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { contentDTO } from "@/lib/data";
import { body, fail, json } from "@/lib/http";
import { joinTags } from "@/lib/utils";
import { removeIconFile } from "@/lib/icons";
import { cacheCover } from "@/lib/covers";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, { params }: Ctx) {
  const deny = await requireAdmin();
  if (deny) return deny;
  const { id } = await params;
  const b = await body<{ title?: string; summary?: string; tags?: string[] | string; note?: string; read?: boolean; categoryId?: string | null; cover?: string; pinned?: boolean }>(req);
  const data: Record<string, unknown> = {};
  if (b.title != null) data.title = b.title.trim().slice(0, 200) || "未命名";
  if (b.summary != null) data.summary = b.summary.slice(0, 500);
  if (b.tags != null) data.tags = joinTags(b.tags);
  if (b.note != null) data.note = b.note.slice(0, 5000);
  if (b.read != null) data.read = !!b.read;
  const newCover = b.cover != null && b.cover.slice(0, 1000) !== (await prisma.content.findUnique({ where: { id }, select: { cover: true } }))?.cover;
  if (b.cover != null && newCover) {
    data.cover = b.cover.slice(0, 1000);
    data.coverFile = "";
    data.coverCheckedAt = null;
  }
  if (b.categoryId !== undefined) data.categoryId = b.categoryId || null;
  if (b.pinned != null) data.pinned = !!b.pinned;
  let c = await prisma.content.update({ where: { id }, data }).catch(() => null);
  if (!c) return fail("内容不存在", 404);
  // a new cover: try to cache it right away (bounded), otherwise the card hot-links it until the backfill does
  if (newCover && c.cover) {
    await Promise.race([cacheCover(id), new Promise((r) => setTimeout(r, 4000))]).catch(() => {});
    c = (await prisma.content.findUnique({ where: { id } })) ?? c;
  }
  return json(contentDTO(c));
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const deny = await requireAdmin();
  if (deny) return deny;
  const { id } = await params;
  const c = await prisma.content.delete({ where: { id } }).catch(() => null);
  if (c?.iconCustom) await removeIconFile(c.iconFile);
  return json({ ok: true });
}
