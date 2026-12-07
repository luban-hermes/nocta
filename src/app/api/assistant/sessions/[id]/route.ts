import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { fail, json } from "@/lib/http";
import { sessionMessages } from "@/lib/assistant-sessions";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const deny = await requireAdmin();
  if (deny) return deny;
  const msgs = await sessionMessages((await params).id);
  return msgs ? json({ items: msgs }) : fail("对话不存在", 404);
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const deny = await requireAdmin();
  if (deny) return deny;
  await prisma.assistantSession.delete({ where: { id: (await params).id } }).catch(() => null);
  return json({ ok: true });
}
