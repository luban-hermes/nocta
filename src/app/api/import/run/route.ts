import { requireAdmin } from "@/lib/auth";
import { body, fail, json } from "@/lib/http";
import { start } from "@/lib/importer";

/** 导入第二步: start the background import of a preview → job (poll /api/import/status?id=) */
export async function POST(req: Request) {
  const deny = await requireAdmin();
  if (deny) return deny;
  const b = await body<{ token?: string; ai?: boolean }>(req);
  try {
    return json(start(b.token ?? "", { ai: !!b.ai }), 202);
  } catch (e) {
    return fail(e instanceof Error ? e.message : "导入失败", 410);
  }
}
