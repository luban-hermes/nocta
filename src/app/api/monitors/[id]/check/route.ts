import { requireAdmin } from "@/lib/auth";
import { fail, json } from "@/lib/http";
import { checkMonitor, checkServerSsh } from "@/lib/monitor";

type Ctx = { params: Promise<{ id: string }> };

/** run a check right now */
export async function POST(_req: Request, { params }: Ctx) {
  const deny = await requireAdmin();
  if (deny) return deny;
  const { id } = await params;
  const s = await checkServerSsh(id);
  if (s) return json({ ok: s.ok, error: s.error ?? "" });
  const r = await checkMonitor(id);
  if (!r) return fail("探针推送的服务器不能立即检查", 400);
  return json({ ok: r.ok, status: r.status, latency: r.latency, error: r.error, sslDays: r.ssl?.days ?? null });
}
